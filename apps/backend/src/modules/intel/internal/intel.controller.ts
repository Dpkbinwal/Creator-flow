import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CreateSourceBody, OpportunityPatch, OpportunityQuery, UpdateSourceBody, UploadSourceBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { IntelService } from './intel.service';

/** Content intelligence (docs/29 §8): a client's sources and the opportunities found in them. Any workspace member. */
@Controller()
export class IntelController {
  constructor(private readonly intel: IntelService) {}

  @Act('intel.read')
  @Get('clients/:id/sources')
  list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.intel.listSources(a, id);
  }

  @Post('clients/:id/sources')
  create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.intel.createSource(a, id, parse(CreateSourceBody, body));
  }

  /** docs/29 §8: an uploaded document (pasted text, or a text / Markdown / HTML file read in the browser). */
  @Act('source.manage')
  @Post('clients/:id/sources/upload')
  upload(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.intel.uploadSource(a, id, parse(UploadSourceBody, body));
  }

  @Patch('intel/sources/:id')
  update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.intel.updateSource(a, id, parse(UpdateSourceBody, body));
  }

  @Delete('intel/sources/:id')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.intel.deleteSource(a, id);
  }

  @Post('intel/sources/:id/fetch')
  @HttpCode(200)
  fetch(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.intel.fetchNow(a, id);
  }

  @Act('intel.read')
  @Get('clients/:id/opportunities')
  opportunities(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.intel.listOpportunities(a, id, parse(OpportunityQuery, q));
  }

  @Patch('intel/opportunities/:id')
  patch(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.intel.patchOpportunity(a, id, parse(OpportunityPatch, body).status);
  }
}
