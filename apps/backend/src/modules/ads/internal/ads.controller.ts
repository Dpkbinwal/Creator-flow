import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { BriefsQuery, CreateBriefBody, GenerateVariantsBody, KeepVariantBody, MakeAdsBody, PatchBriefBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { AdsService } from './ads.service';

/** docs/38 §3.3 Product to ad: product briefs read from a page, ad variants per angle, kept variants made into videos. */
@Controller('ads')
export class AdsController {
  constructor(private readonly ads: AdsService) {}

  @Act('ads.read')
  @Get('briefs')
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.ads.list(a, parse(BriefsQuery, q).clientId);
  }

  /** Queues the page read; the brief comes back `queued` and turns `ready` (or `failed`) on its own. */
  @Act('ads.manage')
  @Post('briefs')
  @HttpCode(202)
  create(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.ads.create(a, parse(CreateBriefBody, body));
  }

  @Act('ads.read')
  @Get('briefs/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.ads.get(a, id);
  }

  @Act('ads.manage')
  @Patch('briefs/:id')
  patch(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ads.patch(a, id, parse(PatchBriefBody, body));
  }

  @Act('ads.manage')
  @Delete('briefs/:id')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.ads.remove(a, id);
  }

  @Act('ads.manage')
  @Post('briefs/:id/read')
  @HttpCode(202)
  reread(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.ads.reread(a, id);
  }

  @Act('ads.generate')
  @Post('briefs/:id/variants')
  @HttpCode(200)
  generate(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ads.generate(a, id, parse(GenerateVariantsBody, body));
  }

  /** "Make N videos": every kept variant of the brief not made yet. */
  @Act('ads.make')
  @Post('briefs/:id/make')
  @HttpCode(200)
  makeKept(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ads.makeKept(a, id, parse(MakeAdsBody, body).projectId);
  }

  @Act('ads.manage')
  @Patch('variants/:id')
  keep(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ads.keep(a, id, parse(KeepVariantBody, body).kept);
  }

  @Act('ads.generate')
  @Post('variants/:id/remake')
  @HttpCode(200)
  remake(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.ads.remake(a, id);
  }

  @Act('ads.make')
  @Post('variants/:id/make')
  @HttpCode(200)
  make(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.ads.makeOne(a, id, parse(MakeAdsBody, body).projectId);
  }
}
