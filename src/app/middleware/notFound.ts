import type { Request, Response } from "express";
import httpStatus from "http-status";

export const notFound = (req: Request, res: Response) => {
    res.status(httpStatus.NOT_FOUND).json({
        success: false,
        message: `Route not found: ${req.method} ${req.originalUrl}`,
        errorSources: [
            {
                path: req.originalUrl,
                message: "Requested API endpoint does not exist",
            },
        ],
    });
};
