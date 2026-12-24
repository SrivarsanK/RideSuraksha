import { cronJobs } from "convex/server";

// Weather & AQI ingestion now runs inside the unified Rust oracle engine (services/oracle-rs).
const crons = cronJobs();

export default crons;
