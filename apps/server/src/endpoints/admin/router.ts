import { fromHono } from "chanfana";
import { Hono } from "hono";
import { rateLimitMiddleware } from "../../foundation/rateLimit";
import { requireServerOwner } from "../../foundation/serverOwner";
import { CreateBackup } from "./createBackup";
import { DownloadBackup } from "./downloadBackup";
import { ConfirmStandbyExport, ExportStandbyKey } from "./exportStandbyKey";
import { ListBackups } from "./listBackups";
import { ListOtaKeys } from "./listOtaKeys";
import { ListOtaReleases, ListOtaTrust } from "./listOtaReleases";
import { RunDailyBackup } from "./runDailyBackup";
import { SignOtaRelease } from "./signOtaRelease";
import { TestAlert } from "./testAlert";
import { ConfirmStandbyCa, ExportStandbyCa, TlsStatus } from "./tlsStatus";

/**
 * Server-wide administration (plans/016 F6.1). Mounted under /v1/admin with
 * every route requiring the `admin` scope (foundation/routeScopes.ts).
 */
export const adminRouter = fromHono(new Hono());

// A backup has the data of every account, and the standby keys control every
// board. Signing a release stays open: each account needs it to update boards.
for (const path of [
	"/backup",
	"/backup/*",
	"/backups",
	"/backups/*",
	"/ota/keys/standby/*",
	"/tls/standby/*",
]) {
	adminRouter.use(path, requireServerOwner);
}
adminRouter.post("/backup", CreateBackup);
adminRouter.post("/backup/daily", RunDailyBackup);
adminRouter.get("/backups", ListBackups);
adminRouter.get("/backups/:id", DownloadBackup);

// Outbound: a tight limit so it cannot be used to spam the target.
adminRouter.use("/alerts/test", rateLimitMiddleware(6, 60_000));
adminRouter.post("/alerts/test", TestAlert);

// OTA signing surface (plans/017 P2). Sensitive mutations share a small
// per-IP bucket; the private key is never returned (standby export is
// encrypted with a caller passphrase and destroys the DATA_DIR copy).
adminRouter.use("/ota/*", rateLimitMiddleware(20, 60_000));
adminRouter.use("/tls/standby/*", rateLimitMiddleware(10, 60_000));
adminRouter.get("/ota/keys", ListOtaKeys);
adminRouter.post("/ota/keys/standby/export", ExportStandbyKey);
adminRouter.post("/ota/keys/standby/confirm", ConfirmStandbyExport);
adminRouter.post("/ota/sign", SignOtaRelease);
adminRouter.get("/ota/releases", ListOtaReleases);
adminRouter.get("/ota/trust", ListOtaTrust);
adminRouter.get("/tls", TlsStatus);
adminRouter.post("/tls/standby/export", ExportStandbyCa);
adminRouter.post("/tls/standby/confirm", ConfirmStandbyCa);
