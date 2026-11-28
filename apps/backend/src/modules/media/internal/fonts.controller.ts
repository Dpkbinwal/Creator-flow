import { Controller, Get, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { BRAND_FONTS } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { brandFont } from '../../../platform/fonts';
import { Public } from '../../auth/public';

/**
 * FR-WS-02: the bundled brand fonts, so the brand kit can preview them (GET /brand-fonts/Poppins-Bold.ttf). Public:
 * they are SIL OFL fonts shipped with the app, nothing per workspace. Only the listed files are served.
 */
@Controller('brand-fonts')
export class FontsController {
  @Public()
  @Get(':file')
  file(@Param('file') file: string, @Res() res: Response) {
    const f = BRAND_FONTS.find((x) => x.file === file);
    const font = f ? brandFont(f.family) : null;
    if (!font) throw Errors.notFound('Font');
    res.setHeader('Content-Type', 'font/ttf');
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.send(font.data);
  }
}
