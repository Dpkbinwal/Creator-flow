import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { PostKitView } from '@cf/shared';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { PostKitService } from './post-kit.service';

/** docs/34 Phase 5: the post kit (caption, hashtags, cover line, cover frame) of a video's newest render. HTTP only. */
@Controller('videos/:videoId/post-kit')
export class PostKitController {
  constructor(private readonly kits: PostKitService) {}

  @Act('video.read')
  @Get()
  async get(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string): Promise<{ kit: PostKitView | null }> {
    return { kit: await this.kits.get(a, videoId) };
  }

  @Act('video.update')
  @Post()
  @HttpCode(200)
  async generate(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string): Promise<{ kit: PostKitView }> {
    return { kit: await this.kits.generate(a, videoId) };
  }
}
