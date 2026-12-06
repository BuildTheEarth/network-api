import { NextFunction, Response } from "express";
import { AddressLookupError } from "../../struct/core/network.js";

export function handleWarpError(error: unknown, res: Response, next: NextFunction): void {
    if (error instanceof AddressLookupError) {
        res.status(502).json({
            success: false,
            error: "Unable to resolve warp address",
            details: {
                reason: error.reason,
                status: error.status,
                contentType: error.contentType,
                bodyExcerpt: error.bodyExcerpt,
            },
        });
        return;
    }

    next(error);
}