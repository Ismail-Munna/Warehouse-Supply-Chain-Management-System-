import { Router } from "express";

const router = Router();

router.get("/ping", (_req, res) => {
    res.json({ success: true, module: "auth" });
});

export const AuthRoutes = router;
