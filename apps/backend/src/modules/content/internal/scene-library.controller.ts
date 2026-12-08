import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CreateSceneEntityBody, UpdateSceneEntityBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { SceneLibraryService } from './scene-library.service';

/** docs/29 §7 V6: a client's scene asset library (recurring characters, settings and props). */
@Controller()
export class SceneLibraryController {
  constructor(private readonly library: SceneLibraryService) {}

  @Act('library.read')
  @Get('clients/:id/library')
  list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.library.list(a, id);
  }

  @Act('library.manage')
  @Post('clients/:id/library')
  create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.library.create(a, id, parse(CreateSceneEntityBody, body));
  }

  @Act('library.manage')
  @Patch('library/:id')
  update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.library.update(a, id, parse(UpdateSceneEntityBody, body));
  }

  @Act('library.manage')
  @Delete('library/:id')
  @HttpCode(204)
  async archive(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.library.archive(a, id);
  }
}
