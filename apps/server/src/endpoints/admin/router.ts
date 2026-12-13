import { fromHono } from "chanfana";
import { Hono } from "hono";
import { CreateBackup } from "./createBackup";
import { DownloadBackup } from "./downloadBackup";
import { ListBackups } from "./listBackups";

/**
 * Server-wide administration (plans/016 F6.1). Mounted under /v1/admin with
 * every route requiring the `admin` scope (foundation/routeScopes.ts).
 */
export const adminRouter = fromHono(new Hono());

adminRouter.post("/backup", CreateBackup);
adminRouter.get("/backups", ListBackups);
adminRouter.get("/backups/:id", DownloadBackup);
