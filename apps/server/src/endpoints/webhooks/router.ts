import { fromHono } from "chanfana";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ACTION_MAX_BODY_BYTES } from "../../foundation/deviceActions";
import { rateLimitMiddleware } from "../../foundation/rateLimit";
import { CreateWebhook, DeleteWebhook, ListWebhooks } from "./manageWebhooks";
import { ReceiveWebhook } from "./receiveWebhook";

/** Shared by `/call/:method` and `/v1/hooks/:id`. */
export const actionBodyLimit = bodyLimit({
	maxSize: ACTION_MAX_BODY_BYTES,
	onError: (c) =>
		c.json(
			{
				success: false,
				error: `Request body exceeds ${ACTION_MAX_BODY_BYTES} bytes.`,
				code: "body_too_large",
			},
			413,
		),
});

/** Management, mounted under /v1/projects/:projectId/devices/:deviceId/webhooks. */
export const webhooksRouter = fromHono(new Hono());
webhooksRouter.get("/", ListWebhooks);
webhooksRouter.post("/", CreateWebhook);
webhooksRouter.delete("/:webhookId", DeleteWebhook);

/** Public receiver, mounted under /v1/hooks before the auth middleware. */
export const hooksRouter = fromHono(new Hono());
hooksRouter.use("/:webhookId", rateLimitMiddleware(120, 60_000));
hooksRouter.use("/:webhookId", actionBodyLimit);
hooksRouter.post("/:webhookId", ReceiveWebhook);
