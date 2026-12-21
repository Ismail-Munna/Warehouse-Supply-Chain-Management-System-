import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { invoiceController } from "./invoice.controller.js";
import { invoiceValidation } from "./invoice.validation.js";

const router = Router();

router.get(
	"/",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(invoiceValidation.listInvoicesSchema),
	invoiceController.listInvoices,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(invoiceValidation.invoiceIdSchema),
	invoiceController.getInvoice,
);

router.get(
	"/:id/pdf",
	auth(UserRole.ADMIN, UserRole.SALES_OFFICER, UserRole.CUSTOMER),
	validateRequest(invoiceValidation.invoiceIdSchema),
	invoiceController.downloadInvoicePdf,
);

export const InvoiceRoutes = router;
