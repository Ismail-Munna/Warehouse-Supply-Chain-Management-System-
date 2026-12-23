import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { UserRole, UserStatus } from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { AppError } from "../../errors/AppError.js";
import { uploadImageBuffer } from "../../lib/cloudinary.js";
import { createInvitation } from "../../lib/invitation.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import { revokeUserSessions } from "../auth/auth.service.js";
import type {
	CreateUserInput,
	ListDriversQuery,
	ListUsersQuery,
	UpdateMyProfileInput,
	UpdateUserInput,
} from "./users.validation.js";

const userInclude = {
	warehouses: {
		include: {
			warehouse: {
				select: {
					id: true,
					name: true,
					code: true,
					city: true,
					isActive: true,
				},
			},
		},
	},
	supplier: true,
	customer: true,
} satisfies Prisma.UserInclude;

const publicUserQuery = {
	omit: { passwordHash: true },
	include: userInclude,
} satisfies Prisma.UserDefaultArgs;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const isExternalRole = (role: UserRole) =>
	role === UserRole.SUPPLIER || role === UserRole.CUSTOMER;

const uniqueWarehouseIds = (ids: string[] | undefined) =>
	Array.from(new Set((ids ?? []).filter((id) => Boolean(id))));

const ensureWarehousesExist = async (ids: string[]) => {
	if (ids.length === 0) return;

	const count = await prisma.warehouse.count({
		where: { id: { in: ids } },
	});

	if (count !== ids.length) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"One or more selected warehouses do not exist",
		);
	}
};

const devInvitationFields = (invitation: { token: string; link: string }) =>
	config.env !== "production"
		? { inviteToken: invitation.token, inviteLink: invitation.link }
		: {};

const toDeliveryAddressesJson = (
	value: UpdateMyProfileInput["deliveryAddresses"],
) =>
	value === undefined ? undefined : (value as unknown as Prisma.InputJsonValue);

const getUserById = async (id: string) => {
	const user = await prisma.user.findUnique({
		where: { id },
		...publicUserQuery,
	});

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	return user;
};

const listUsers = async (query: ListUsersQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.UserWhereInput = {};

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{ email: { contains: query.searchTerm, mode: "insensitive" } },
			{ phone: { contains: query.searchTerm, mode: "insensitive" } },
			{
				employeeCode: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
		];
	}

	if (query.role) where.role = query.role;
	if (query.status) where.status = query.status;

	if (query.warehouseId) {
		where.warehouses = {
			some: { warehouseId: query.warehouseId },
		};
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.UserOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.user.count({ where }),
		prisma.user.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			...publicUserQuery,
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createUser = async (payload: CreateUserInput) => {
	const email = normalizeEmail(payload.email);
	const existingEmail = await prisma.user.findUnique({ where: { email } });

	if (existingEmail) {
		throw new AppError(
			httpStatus.CONFLICT,
			`A user with email "${email}" already exists`,
		);
	}

	if (payload.employeeCode) {
		const existingCode = await prisma.user.findUnique({
			where: { employeeCode: payload.employeeCode },
		});

		if (existingCode) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Employee code "${payload.employeeCode}" already exists`,
			);
		}
	}

	const warehouseIds = uniqueWarehouseIds(payload.warehouseIds);

	if (isExternalRole(payload.role) && warehouseIds.length > 0) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Supplier and customer accounts cannot be assigned to warehouses",
		);
	}

	await ensureWarehousesExist(warehouseIds);

	const data: Prisma.UserCreateInput = {
		name: payload.name,
		email,
		role: payload.role,
		phone: payload.phone ?? null,
		employeeCode: payload.employeeCode || null,
		vehicleNumber: payload.vehicleNumber ?? null,
		licenceNumber: payload.licenceNumber ?? null,
	};

	if (warehouseIds.length > 0) {
		data.warehouses = {
			create: warehouseIds.map((warehouseId) => ({ warehouseId })),
		};
	}

	if (payload.role === UserRole.SUPPLIER) {
		data.supplier = {
			create: {
				companyName: payload.companyName ?? payload.name,
				contactPerson: payload.contactPerson ?? payload.name,
				phone: payload.phone ?? null,
				address: payload.address ?? null,
				paymentTerms: payload.paymentTerms ?? null,
			},
		};
	}

	if (payload.role === UserRole.CUSTOMER) {
		data.customer = {
			create: {
				name: payload.name,
				contactPerson: payload.contactPerson ?? payload.name,
				phone: payload.phone ?? null,
				billingAddress: payload.billingAddress ?? payload.address ?? null,
				deliveryAddresses: toDeliveryAddressesJson(payload.deliveryAddresses),
			},
		};
	}

	const created = await prisma.user.create({
		data,
		...publicUserQuery,
	});

	const invitation = await createInvitation(
		{
			id: created.id,
			name: created.name,
			email: created.email,
		},
		{ throwOnEmailError: false },
	);

	return {
		user: created,
		emailSent: invitation.emailSent,
		emailDeliveryStatus: invitation.emailDeliveryStatus,
		emailMode: invitation.emailMode,
		...(invitation.emailMessageId
			? { emailMessageId: invitation.emailMessageId }
			: {}),
		...(invitation.emailError ? { emailError: invitation.emailError } : {}),
		...(invitation.emailErrorCode
			? { emailErrorCode: invitation.emailErrorCode }
			: {}),
		...devInvitationFields(invitation),
	};
};

const updateUser = async (id: string, payload: UpdateUserInput) => {
	const existing = await prisma.user.findUnique({ where: { id } });

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	const email = payload.email ? normalizeEmail(payload.email) : undefined;

	if (email && email !== existing.email) {
		const duplicate = await prisma.user.findUnique({ where: { email } });

		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`A user with email "${email}" already exists`,
			);
		}
	}

	if (payload.employeeCode && payload.employeeCode !== existing.employeeCode) {
		const duplicate = await prisma.user.findUnique({
			where: { employeeCode: payload.employeeCode },
		});

		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Employee code "${payload.employeeCode}" already exists`,
			);
		}
	}

	const finalRole = payload.role ?? existing.role;
	const warehouseIds = uniqueWarehouseIds(payload.warehouseIds);

	if (
		isExternalRole(finalRole) &&
		payload.warehouseIds !== undefined &&
		warehouseIds.length > 0
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Supplier and customer accounts cannot be assigned to warehouses",
		);
	}

	if (!isExternalRole(finalRole) && payload.warehouseIds !== undefined) {
		await ensureWarehousesExist(warehouseIds);
	}

	const updated = await prisma.$transaction(async (tx) => {
		const data: Prisma.UserUpdateInput = {};

		if (payload.name !== undefined) data.name = payload.name;
		if (email !== undefined) data.email = email;
		if (payload.role !== undefined) data.role = payload.role;
		if (payload.phone !== undefined) data.phone = payload.phone;
		if (payload.employeeCode !== undefined) {
			data.employeeCode = payload.employeeCode || null;
		}
		if (payload.vehicleNumber !== undefined) {
			data.vehicleNumber = payload.vehicleNumber;
		}
		if (payload.licenceNumber !== undefined) {
			data.licenceNumber = payload.licenceNumber;
		}

		if (Object.keys(data).length > 0) {
			await tx.user.update({ where: { id }, data });
		}

		if (isExternalRole(finalRole)) {
			await tx.userWarehouse.deleteMany({ where: { userId: id } });
		} else if (payload.warehouseIds !== undefined) {
			await tx.userWarehouse.deleteMany({ where: { userId: id } });

			if (warehouseIds.length > 0) {
				await tx.userWarehouse.createMany({
					data: warehouseIds.map((warehouseId) => ({
						userId: id,
						warehouseId,
					})),
					skipDuplicates: true,
				});
			}
		}

		const fallbackName = payload.name ?? existing.name;
		const fallbackPhone = payload.phone ?? existing.phone ?? null;

		if (finalRole === UserRole.SUPPLIER) {
			const update: Prisma.SupplierUpdateInput = {};
			if (payload.companyName !== undefined) {
				update.companyName = payload.companyName;
			}
			if (payload.contactPerson !== undefined) {
				update.contactPerson = payload.contactPerson;
			}
			if (payload.phone !== undefined) update.phone = payload.phone;
			if (payload.address !== undefined) update.address = payload.address;
			if (payload.paymentTerms !== undefined) {
				update.paymentTerms = payload.paymentTerms;
			}

			await tx.supplier.upsert({
				where: { userId: id },
				update,
				create: {
					userId: id,
					companyName: payload.companyName ?? fallbackName,
					contactPerson: payload.contactPerson ?? fallbackName,
					phone: fallbackPhone,
					address: payload.address ?? null,
					paymentTerms: payload.paymentTerms ?? null,
				},
			});
		}

		if (finalRole === UserRole.CUSTOMER) {
			const update: Prisma.CustomerUpdateInput = {};
			if (payload.name !== undefined) update.name = payload.name;
			if (payload.contactPerson !== undefined) {
				update.contactPerson = payload.contactPerson;
			}
			if (payload.phone !== undefined) update.phone = payload.phone;
			if (payload.billingAddress !== undefined) {
				update.billingAddress = payload.billingAddress;
			}
			if (payload.deliveryAddresses !== undefined) {
				update.deliveryAddresses = toDeliveryAddressesJson(
					payload.deliveryAddresses,
				);
			}

			await tx.customer.upsert({
				where: { userId: id },
				update,
				create: {
					userId: id,
					name: fallbackName,
					contactPerson: payload.contactPerson ?? fallbackName,
					phone: fallbackPhone,
					billingAddress: payload.billingAddress ?? payload.address ?? null,
					deliveryAddresses: toDeliveryAddressesJson(payload.deliveryAddresses),
				},
			});
		}

		return tx.user.findUnique({
			where: { id },
			...publicUserQuery,
		});
	});

	if (!updated) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	return updated;
};

const updateUserStatus = async (
	id: string,
	status: "ACTIVE" | "BLOCKED",
	actorId: string,
) => {
	const user = await prisma.user.findUnique({ where: { id } });

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	if (user.status === status) {
		return getUserById(id);
	}

	if (status === "BLOCKED") {
		if (id === actorId) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"You cannot block your own account",
			);
		}

		if (user.status === "INVITED") {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Only active users can be blocked",
			);
		}

		if (user.role === UserRole.ADMIN) {
			const otherActiveAdmins = await prisma.user.count({
				where: {
					role: UserRole.ADMIN,
					status: "ACTIVE",
					id: { not: id },
				},
			});

			if (otherActiveAdmins === 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"You cannot block the last active admin",
				);
			}
		}

		await prisma.user.update({
			where: { id },
			data: { status: "BLOCKED" },
		});
		await revokeUserSessions(id);

		return getUserById(id);
	}

	if (user.status === "INVITED" || !user.passwordHash) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"User must set a password using the invitation link before being activated",
		);
	}

	await prisma.user.update({
		where: { id },
		data: { status: "ACTIVE" },
	});

	return getUserById(id);
};

const resendInvite = async (id: string) => {
	const user = await prisma.user.findUnique({ where: { id } });

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	if (user.status !== "INVITED") {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Invitations can only be resent to invited users",
		);
	}

	const invitation = await createInvitation(
		{
			id: user.id,
			name: user.name,
			email: user.email,
		},
		{ throwOnEmailError: true },
	);

	const safeUser = await getUserById(id);

	return {
		user: safeUser,
		emailSent: invitation.emailSent,
		emailDeliveryStatus: invitation.emailDeliveryStatus,
		emailMode: invitation.emailMode,
		...(invitation.emailMessageId
			? { emailMessageId: invitation.emailMessageId }
			: {}),
		...devInvitationFields(invitation),
	};
};

const updateMyProfile = async (
	userId: string,
	payload: UpdateMyProfileInput,
) => {
	const user = await prisma.user.findUnique({ where: { id: userId } });

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	if (
		(payload.vehicleNumber !== undefined ||
			payload.licenceNumber !== undefined) &&
		user.role !== UserRole.DRIVER
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Vehicle and licence fields are only available to drivers",
		);
	}

	if (
		(payload.companyName !== undefined ||
			payload.address !== undefined ||
			payload.paymentTerms !== undefined) &&
		user.role !== UserRole.SUPPLIER
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Supplier profile fields are only available to suppliers",
		);
	}

	if (
		(payload.billingAddress !== undefined ||
			payload.deliveryAddresses !== undefined) &&
		user.role !== UserRole.CUSTOMER
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Customer profile fields are only available to customers",
		);
	}

	if (
		payload.contactPerson !== undefined &&
		user.role !== UserRole.SUPPLIER &&
		user.role !== UserRole.CUSTOMER
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Contact person is only available to supplier and customer accounts",
		);
	}

	await prisma.$transaction(async (tx) => {
		const data: Prisma.UserUpdateInput = {};

		if (payload.name !== undefined) data.name = payload.name;
		if (payload.phone !== undefined) data.phone = payload.phone;
		if (payload.profileImage !== undefined) {
			data.profileImage = payload.profileImage;
		}
		if (payload.vehicleNumber !== undefined) {
			data.vehicleNumber = payload.vehicleNumber;
		}
		if (payload.licenceNumber !== undefined) {
			data.licenceNumber = payload.licenceNumber;
		}

		if (Object.keys(data).length > 0) {
			await tx.user.update({ where: { id: userId }, data });
		}

		const fallbackName = payload.name ?? user.name;
		const fallbackPhone = payload.phone ?? user.phone ?? null;

		if (user.role === UserRole.SUPPLIER) {
			const update: Prisma.SupplierUpdateInput = {};
			if (payload.companyName !== undefined) {
				update.companyName = payload.companyName;
			}
			if (payload.contactPerson !== undefined) {
				update.contactPerson = payload.contactPerson;
			}
			if (payload.phone !== undefined) update.phone = payload.phone;
			if (payload.address !== undefined) update.address = payload.address;
			if (payload.paymentTerms !== undefined) {
				update.paymentTerms = payload.paymentTerms;
			}

			await tx.supplier.upsert({
				where: { userId },
				update,
				create: {
					userId,
					companyName: payload.companyName ?? fallbackName,
					contactPerson: payload.contactPerson ?? fallbackName,
					phone: fallbackPhone,
					address: payload.address ?? null,
					paymentTerms: payload.paymentTerms ?? null,
				},
			});
		}

		if (user.role === UserRole.CUSTOMER) {
			const update: Prisma.CustomerUpdateInput = {};
			if (payload.name !== undefined) update.name = payload.name;
			if (payload.contactPerson !== undefined) {
				update.contactPerson = payload.contactPerson;
			}
			if (payload.phone !== undefined) update.phone = payload.phone;
			if (payload.billingAddress !== undefined) {
				update.billingAddress = payload.billingAddress;
			}
			if (payload.deliveryAddresses !== undefined) {
				update.deliveryAddresses = toDeliveryAddressesJson(
					payload.deliveryAddresses,
				);
			}

			await tx.customer.upsert({
				where: { userId },
				update,
				create: {
					userId,
					name: fallbackName,
					contactPerson: payload.contactPerson ?? fallbackName,
					phone: fallbackPhone,
					billingAddress: payload.billingAddress ?? null,
					deliveryAddresses: toDeliveryAddressesJson(payload.deliveryAddresses),
				},
			});
		}
	});

	return getUserById(userId);
};

const uploadProfileImage = async (
	userId: string,
	file: { buffer: Buffer; mimetype: string },
) => {
	const existing = await prisma.user.findUnique({
		where: { id: userId },
		select: { id: true },
	});

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	const url = await uploadImageBuffer(file.buffer, file.mimetype);

	await prisma.user.update({
		where: { id: userId },
		data: { profileImage: url },
	});

	return getUserById(userId);
};

const listEligibleDrivers = async (
	query: ListDriversQuery,
	user: RequestUser,
) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.UserWhereInput = {
		role: UserRole.DRIVER,
		status: UserStatus.ACTIVE,
	};

	const scopeIds = await getWarehouseScopeIds(user);

	if (query.warehouseId) {
		await assertWarehouseAccess(user, query.warehouseId);
		where.warehouses = {
			some: { warehouseId: query.warehouseId },
		};
	} else if (scopeIds !== null) {
		if (scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.warehouses = {
			some: { warehouseId: { in: scopeIds } },
		};
	}

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{
				vehicleNumber: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
			{
				licenceNumber: {
					contains: query.searchTerm,
					mode: "insensitive",
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "name"]: query.sortOrder ?? "asc",
	} as Prisma.UserOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.user.count({ where }),
		prisma.user.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			select: {
				id: true,
				name: true,
				vehicleNumber: true,
				licenceNumber: true,
			},
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

export const usersService = {
	listUsers,
	listEligibleDrivers,
	getUserById,
	createUser,
	updateUser,
	updateUserStatus,
	resendInvite,
	updateMyProfile,
	uploadProfileImage,
};
