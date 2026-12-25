import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateProjectBody, ProjectListQuery, UpdateProjectBody } from '@cf/shared';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { ProjectsService } from './projects.service';

/** Projects (docs/09 §2.2). EDT+; scoped to the caller's workspace. HTTP only: the rules live in ProjectsService (docs/29 §5.2). */
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Act('project.read')
  @Get()
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.projects.list(a, parse(ProjectListQuery, q));
  }

  @Act('project.create')
  @Post()
  async create(@CurrentAuth() a: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const p = await this.projects.create(a, parse(CreateProjectBody, body));
    res.status(201);
    setEtag(res, p.version);
    return p;
  }

  @Act('project.read')
  @Get(':id')
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.projects.get(a, id);
    setEtag(res, p.version);
    return p;
  }

  @Act('project.update')
  @Patch(':id')
  async update(
    @CurrentAuth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(UpdateProjectBody, body);
    const p = await this.projects.update(a, id, requireIfMatch(ifMatch), input);
    setEtag(res, p.version);
    return p;
  }
}
