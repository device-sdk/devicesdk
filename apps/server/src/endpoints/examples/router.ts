import { fromHono } from "chanfana";
import { Hono } from "hono";
import { GetExample, ListExamples } from "./examples";

export const examplesRouter = fromHono(new Hono());

examplesRouter.get("/", ListExamples);
examplesRouter.get("/:exampleId", GetExample);
