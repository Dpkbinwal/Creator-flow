import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { PatchSceneBody, ProjectVoiceBody, RegenerateSceneBody, SaveScriptBody, SCRIPT_LANGUAGE_IDS, VoicePreviewBody, VOICES } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, ApiKeyAllowed } from '../../auth/public';
import { ContentService, type VideoRef } from './content.service';

const Lang = z.object({ language: z.enum(SCRIPT_LANGUAGE_IDS).optional() });
const VersionQuery = z.object({ version: z.coerce.number().int().min(1).optional() });
const RestoreBody = z.object({ language: z.enum(SCRIPT_LANGUAGE_IDS) }).strict();

/**
 * Content API (docs/09 §2.4). Any workspace member may read and edit content; isolation is per workspace.
 * Per-video documents have two routes (docs/23): `videos/:videoId/...` and the original `projects/:id/...`,
 * which works on the project's newest video. Niches stay project-level; ideas are a project backlog.
 */
@Controller()
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @Get('projects/:id/niches')
  niches(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.content.niches(a, id, parse(VersionQuery, q).version);
  }

  // ── ideas ──
  /** docs/23 P5: every idea of the project and the video that used it. */
  @Get('projects/:id/idea-backlog')
  backlog(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.content.backlog(a, id); }

  @Get('projects/:id/ideas')
  ideas(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.content.ideas(a, { projectId: id }); }
  @Get('videos/:videoId/ideas')
  videoIdeas(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) { return this.content.ideas(a, { videoId }); }

  @Post('projects/:id/ideas/:ideaId/choose')
  @HttpCode(200)
  choose(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('ideaId', ParseUUIDPipe) ideaId: string) { return this.content.chooseIdea(a, { projectId: id }, ideaId); }
  @Post('videos/:videoId/ideas/:ideaId/choose')
  @HttpCode(200)
  videoChoose(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Param('ideaId', ParseUUIDPipe) ideaId: string) { return this.content.chooseIdea(a, { videoId }, ideaId); }

  // ── scripts ──
  @Get('projects/:id/scripts')
  scripts(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) { return this.content.scripts(a, { projectId: id }, parse(Lang, q).language); }
  @Get('videos/:videoId/scripts')
  videoScripts(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Query() q: unknown) { return this.content.scripts(a, { videoId }, parse(Lang, q).language); }

  @Get('projects/:id/scripts/:version')
  scriptVersion(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Query() q: unknown) {
    return this.content.scriptVersion(a, { projectId: id }, version, parse(Lang, q).language);
  }
  @Get('videos/:videoId/scripts/:version')
  videoScriptVersion(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Param('version', ParseIntPipe) version: number, @Query() q: unknown) {
    return this.content.scriptVersion(a, { videoId }, version, parse(Lang, q).language);
  }

  @Post('projects/:id/scripts')
  saveScript(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.content.saveScript(a, { projectId: id }, parse(SaveScriptBody, body)); }
  @Post('videos/:videoId/scripts')
  videoSaveScript(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown) { return this.content.saveScript(a, { videoId }, parse(SaveScriptBody, body)); }

  @Post('projects/:id/scripts/:version/restore')
  restore(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Body() body: unknown) {
    return this.content.restoreScript(a, { projectId: id }, version, parse(RestoreBody, body).language);
  }
  @Post('videos/:videoId/scripts/:version/restore')
  videoRestore(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Param('version', ParseIntPipe) version: number, @Body() body: unknown) {
    return this.content.restoreScript(a, { videoId }, version, parse(RestoreBody, body).language);
  }

  // ── storyboard (scenes are addressed by id, so their routes are video-agnostic) ──
  @Get('projects/:id/storyboard')
  storyboard(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.content.storyboard(a, { projectId: id }); }
  @Get('videos/:videoId/storyboard')
  videoStoryboard(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) { return this.content.storyboard(a, { videoId }); }

  @Patch('scenes/:sceneId')
  patchScene(@CurrentAuth() a: AuthContext, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() body: unknown) {
    return this.content.patchScene(a, sceneId, parse(PatchSceneBody, body));
  }

  @ApiKeyAllowed('spend')
  @Post('scenes/:sceneId/regenerate')
  @HttpCode(200)
  regenerateScene(@CurrentAuth() a: AuthContext, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() body: unknown) {
    return this.content.regenerateScene(a, sceneId, parse(RegenerateSceneBody, body ?? {}).guidance);
  }

  // ── voice ──
  @Get('projects/:id/voice')
  voice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.content.voice(a, { projectId: id }); }
  @Get('videos/:videoId/voice')
  videoVoice(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) { return this.content.voice(a, { videoId }); }

  /** FR-VO-03: speak one line again; the rest of the track is kept (a new voice track version). */
  @Post('projects/:id/voice/lines/:lineNo/regenerate')
  @HttpCode(200)
  regenerateLine(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('lineNo', ParseIntPipe) lineNo: number) {
    return this.content.regenerateLine(a, { projectId: id }, lineNo);
  }
  @Post('videos/:videoId/voice/lines/:lineNo/regenerate')
  @HttpCode(200)
  videoRegenerateLine(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Param('lineNo', ParseIntPipe) lineNo: number) {
    return this.content.regenerateLine(a, { videoId }, lineNo);
  }

  @Get('voices')
  voices() {
    return { items: VOICES };
  }

  /** Project route = the project default voice; video route = that video's own voice. */
  @Put('projects/:id/voice')
  setVoice(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.setVoiceFor(a, { projectId: id }, body); }
  @Put('videos/:videoId/voice')
  videoSetVoice(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown) { return this.setVoiceFor(a, { videoId }, body); }
  private setVoiceFor(a: AuthContext, ref: VideoRef, body: unknown) {
    const { voice, speed } = parse(ProjectVoiceBody, body);
    return this.content.setVoice(a, ref, voice, speed);
  }

  @Post('projects/:id/voice/preview')
  @HttpCode(200)
  preview(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.previewFor(a, { projectId: id }, body); }
  @Post('videos/:videoId/voice/preview')
  @HttpCode(200)
  videoPreview(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown) { return this.previewFor(a, { videoId }, body); }
  private previewFor(a: AuthContext, ref: VideoRef, body: unknown) {
    const { voice, speed, text } = parse(VoicePreviewBody, body);
    return this.content.preview(a, ref, voice, speed, text);
  }
}
