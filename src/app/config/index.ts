import "dotenv/config";

const config = {
    env: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT) || 5000,
    frontend_url: process.env.FRONTEND_URL || "http://localhost:3000",
    database_url: process.env.DATABASE_URL || "",
};

export default config;
