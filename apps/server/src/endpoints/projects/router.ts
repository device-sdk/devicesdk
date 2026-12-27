import { fromHono } from "chanfana";
import { Hono } from "hono";
import { GetProjectMetrics } from "../metrics/getProjectMetrics";
import { CreateProject } from "./createProject";
import { DeleteProject } from "./deleteProject";
import { GetProject } from "./getProject";
import { ListProjects } from "./listProjects";
import {
	ListProjectMembers,
	RemoveProjectMember,
	SetProjectMember,
} from "./projectMembers";
import { GetProjectOta, UpdateProjectOta } from "./projectOta";
import { GetProjectPanel, SetProjectPanel } from "./projectPanel";
import { UpdateProject } from "./updateProject";

export const projectsRouter = fromHono(new Hono());

projectsRouter.get("/", ListProjects);
projectsRouter.post("/", CreateProject);
projectsRouter.get("/:projectId", GetProject);
projectsRouter.get("/:projectId/metrics", GetProjectMetrics);
projectsRouter.get("/:projectId/ota", GetProjectOta);
projectsRouter.post("/:projectId/ota", UpdateProjectOta);
projectsRouter.get("/:projectId/panel", GetProjectPanel);
projectsRouter.put("/:projectId/panel", SetProjectPanel);
projectsRouter.get("/:projectId/members", ListProjectMembers);
projectsRouter.put("/:projectId/members", SetProjectMember);
projectsRouter.delete("/:projectId/members/:userId", RemoveProjectMember);
projectsRouter.put("/:projectId", UpdateProject);
projectsRouter.delete("/:projectId", DeleteProject);
