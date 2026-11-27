import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { PatchSceneBody, ProjectVoiceBody, RegenerateSceneBody, SaveScriptBody, VoicePreviewBody, VOICES } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { ContentService } from './content.service';

const Lang = z.object({ language: z.enum(['en', 'hi']).optional() });
const VersionQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

/** Content API (docs/09 §2.4). Any workspace member may read and edit content; isolation is per workspace. */
@Controller()
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @Get('projects/:id/niches')
  niches(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.content.niches(a, id, parse(VersionQuery, q).version);
  }

  @Get('projects/:id/ideas')
  ideas(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.content.ideas(a, id);
  }

  @Post('projects/:id/ideas/:ideaId/choose')
  @HttpCode(200)
  choose(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('ideaId', ParseUUIDPipe) ideaId: string) {
    return this.content.chooseIdea(a, id, ideaId);
  }

  @Get('projects/:id/scripts')
  scripts(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.content.scripts(a, id, parse(Lang, q).language);
  }

  @Get('projects/:id/scripts/:version')
  scriptVersion(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Query() q: unknown) {
    return this.content.scriptVersion(a, id, version, parse(Lang, q).language);
  }

  @Post('projects/:id/scripts')
  saveScript(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.content.saveScript(a, id, parse(SaveScriptBody, body));
  }

  @Post('projects/:id/scripts/:version/restore')
  restore(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Body() body: unknown) {
    const { language } = parse(z.object({ language: z.enum(['en', 'hi']) }).strict(), body);
    return this.content.restoreScript(a, id, version, language);
  }

  @Get('projects/:id/storyboard')
  storyboard(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.content.storyboard(a, id);
  }

  @Patch('scenes/:sceneId')
  patchScene(@CurrentAuth() a: AuthContext, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() body: unknown) {
    return this.content.patchScene(a, sceneId, parse(PatchSceneBody, body));
  }

  @Post('scenes/:sceneId/regenerate')
  @HttpCode(200)
  regenerateScene(@CurrentAuth() a: AuthContext, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() body: unknown) {
    return this.content.regenerateScene(a, sceneId, parse(RegenerateSceneBody, body ?? {}).guidance);
  }

  @Get('projects/:id/voice')
  voice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.content.voice(a, id);
  }

  @Get('voices')
  voices() {
    return { items: VOICES };
  }

  @Put('projects/:id/voice')
  setVoice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { voice, speed } = parse(ProjectVoiceBody, body);
    return this.content.setProjectVoice(a, id, voice, speed);
  }

  @Post('projects/:id/voice/preview')
  @HttpCode(200)
  preview(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { voice, speed, text } = parse(VoicePreviewBody, body);
    return this.content.preview(a, id, voice, speed, text);
  }
}
