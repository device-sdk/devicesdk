import { fromHono } from "chanfana";
import { Hono } from "hono";
import { rateLimitMiddleware } from "../../foundation/rateLimit";
import { GetDeviceMetrics } from "../metrics/getDeviceMetrics";
import { CreateDevice } from "./createDevice";
import { DeleteDevice } from "./deleteDevice";
import { DownloadFirmware } from "./downloadFirmware";
import { DownloadOta } from "./downloadOta";
import { GetDevice } from "./getDevice";
import { GetDeviceEntities } from "./getDeviceEntities";
import { GetDeviceState } from "./getDeviceState";
import { GetDeviceStateHistory } from "./getDeviceStateHistory";
import { GetDeviceStatus } from "./getDeviceStatus";
import { GetOtaStatus } from "./getOtaStatus";
import { ListDevices } from "./listDevices";
import { PlanDeviceOta } from "./planOta";
import { RevokeDeviceToken } from "./revokeDeviceToken";
import { RotateDeviceToken } from "./rotateDeviceToken";
import { SendDeviceCommand } from "./sendCommand";
import { UpdateDevice } from "./updateDevice";
import { UpsertDeviceEntities } from "./upsertDeviceEntities";

export const devicesRouter = fromHono(new Hono());

// One OTA offer/download per device; this is an additional IP-level guard.
devicesRouter.use("/:deviceId/ota", rateLimitMiddleware(20, 60_000));
devicesRouter.use("/:deviceId/ota/*", rateLimitMiddleware(20, 60_000));

devicesRouter.get("/", ListDevices);
devicesRouter.post("/", CreateDevice);
devicesRouter.get("/:deviceId", GetDevice);
devicesRouter.put("/:deviceId", UpdateDevice);
devicesRouter.delete("/:deviceId", DeleteDevice);
devicesRouter.get("/:deviceId/status", GetDeviceStatus);
devicesRouter.get("/:deviceId/metrics", GetDeviceMetrics);
devicesRouter.get("/:deviceId/entities", GetDeviceEntities);
devicesRouter.put("/:deviceId/entities", UpsertDeviceEntities);
devicesRouter.get("/:deviceId/state", GetDeviceState);
devicesRouter.get("/:deviceId/state/:entity", GetDeviceStateHistory);
devicesRouter.post("/:deviceId/firmware", DownloadFirmware);
devicesRouter.get("/:deviceId/ota", GetOtaStatus);
devicesRouter.get("/:deviceId/ota/:build", DownloadOta);
devicesRouter.post("/:deviceId/command", SendDeviceCommand);
devicesRouter.post("/:deviceId/ota", PlanDeviceOta);
devicesRouter.post("/:deviceId/token", RotateDeviceToken);
devicesRouter.delete("/:deviceId/token", RevokeDeviceToken);
