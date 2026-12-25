import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { EditHookVariantBody, GenerateHooksBody, HOOK_LABELS, PatchHookTestBody, PickHookWinnerBody, StartHookTestBody, type HookLabel } from '@cf/shared';
import { z } from 'zod';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { HookLabService } from './hook-lab.service';

const Label = z.enum(HOOK_LABELS);

/** docs/38 §3.7 Hook lab: three openings for one video, scored before posting, then tested; the winner rewrites line 1. */
@Controller('videos/:id/hooks')
export class HookLabController {
  constructor(private readonly hooks: HookLabService) {}

  /** The openings (best predicted score first), the current test and the video's still for the cover previews. */
  @Act('hooks.read')
  @Get()
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.hooks.view(a, id);
  }

  /** Writes three new openings from the script's first line and topic (on a worker), replacing the previous ones. */
  @Act('hooks.generate')
  @Post()
  @HttpCode(200)
  generate(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.hooks.generate(a, id, parse(GenerateHooksBody, body ?? {}));
  }

  /** Starts the live test (simulated until platform split-test access). */
  @Act('hooks.test')
  @Post('test')
  @HttpCode(201)
  startTest(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.hooks.startTest(a, id, parse(StartHookTestBody, body ?? {}).autoPick);
  }

  /** Turns auto-pick on or off for the running test. */
  @Act('hooks.test')
  @Patch('test')
  patchTest(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.hooks.patchTest(a, id, parse(PatchHookTestBody, body));
  }

  /** Makes an opening the main one: freezes the test, writes the script's next version, feeds the learning loop. */
  @Act('hooks.decide')
  @Post('winner')
  @HttpCode(200)
  winner(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(PickHookWinnerBody, body);
    return this.hooks.pickWinner(a, id, b.label, b.rerender);
  }

  /** Edits one opening's hook, cover text or cover picture before testing (scored again). */
  @Act('hooks.test')
  @Patch(':label')
  edit(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('label') label: string, @Body() body: unknown) {
    return this.hooks.edit(a, id, parse(Label, label) as HookLabel, parse(EditHookVariantBody, body));
  }
}
