import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { CreateMotionTemplateBody, PreviewMotionBody, SaveMotionTemplateBody, TEMPLATE_KEY } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { MotionTemplateService } from './templates.service';

/** docs/29 §7 V10: the Motion template registry and preview studio. */
@Controller('motion-templates')
export class MotionTemplateController {
  constructor(private readonly templates: MotionTemplateService) {}

  @Act('motion_template.read')
  @Get()
  list(@CurrentAuth() a: AuthContext) {
    return this.templates.list(a);
  }

  @Act('motion_template.read')
  @Post('preview')
  @HttpCode(200)
  preview(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.templates.preview(a, parse(PreviewMotionBody, body));
  }

  @Act('motion_template.manage')
  @Post()
  create(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.templates.create(a, parse(CreateMotionTemplateBody, body));
  }

  @Act('motion_template.read')
  @Get(':key/versions')
  versions(@CurrentAuth() a: AuthContext, @Param('key') key: string) {
    return this.templates.versions(a, parse(TEMPLATE_KEY, key));
  }

  @Act('motion_template.manage')
  @Put(':key')
  save(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) {
    return this.templates.save(a, parse(TEMPLATE_KEY, key), parse(SaveMotionTemplateBody, body));
  }

  @Act('motion_template.manage')
  @Delete(':key')
  @HttpCode(204)
  async archive(@CurrentAuth() a: AuthContext, @Param('key') key: string) {
    await this.templates.archive(a, parse(TEMPLATE_KEY, key));
  }
}
