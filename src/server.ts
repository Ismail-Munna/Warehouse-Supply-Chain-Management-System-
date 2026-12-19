import "dotenv/config";
import config from "./app/config/index.js";
import app from "./app.js";

const PORT = config.port;

app.listen(PORT, () => {
	console.log(`Server running on http://localhost:${PORT}`);
});
