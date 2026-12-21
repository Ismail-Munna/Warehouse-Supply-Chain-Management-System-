import httpStatus from "http-status";
import multer from "multer";
import { AppError } from "../errors/AppError.js";

export const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: 5 * 1024 * 1024,
	},
	fileFilter: (_req, file, callback) => {
		if (!file.mimetype.startsWith("image/")) {
			callback(
				new AppError(
					httpStatus.BAD_REQUEST,
					"Only image files are allowed for profile pictures",
				),
			);
			return;
		}

		callback(null, true);
	},
});
