import { Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { PlaybookSummaryService } from './playbook-summary.service';

/** docs/29 §9.3: ask the insight-summariser skill to explain a client's playbook (runs on the interactive lane). */
@Controller('clients/:id/playbook')
export class PlaybookSummaryController {
  constructor(private readonly summaries: PlaybookSummaryService) {}

  @Act('playbook.edit')
  @Post('summary')
  @HttpCode(200)
  summarise(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.summaries.summarise(a, id);
  }
}
