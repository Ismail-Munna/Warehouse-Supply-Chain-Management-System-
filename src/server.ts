import "dotenv/config";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";

const app = express();
const PORT = Number(process.env.PORT) || 5000;

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.get("/health", (_req, res) => {
	res.json({ ok: true, service: "wear_house_backend" });
});

app.listen(PORT, () => {
	console.log(`Server running on http://localhost:${PORT}`);
});
