import { fromHono } from "chanfana";
import { Hono } from "hono";
import { GetProjectMetrics } from "../metrics/getProjectMetrics";
import { CreateProject } from "./createProject";
import { DeleteProject } from "./deleteProject";
import { GetProject } from "./getProject";
import { ListProjects } from "./listProjects";
import { GetProjectOta, UpdateProjectOta } from "./projectOta";
import { UpdateProject } from "./updateProject";

export const projectsRouter = fromHono(new Hono());

projectsRouter.get("/", ListProjects);
projectsRouter.post("/", CreateProject);
projectsRouter.get("/:projectId", GetProject);
projectsRouter.get("/:projectId/metrics", GetProjectMetrics);
projectsRouter.get("/:projectId/ota", GetProjectOta);
projectsRouter.post("/:projectId/ota", UpdateProjectOta);
projectsRouter.put("/:projectId", UpdateProject);
projectsRouter.delete("/:projectId", DeleteProject);
