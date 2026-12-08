// The ONLY importable surface of the workspace module (docs/06 §4 boundary rules).
export { WorkspaceModule } from '../workspace.module';
export { ProjectsService, projectView } from '../internal/projects.service';
// docs/29 §5.2 application services (controllers, MCP tools and agent tools call these).
export { ClientsService } from '../internal/clients.service';
export { VideosService } from '../internal/videos.service';
export type { ProjectView } from '../internal/projects.service';
