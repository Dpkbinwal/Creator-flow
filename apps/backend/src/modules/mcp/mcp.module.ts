import { Module } from '@nestjs/common';
import { McpController } from './internal/mcp.controller';

/** docs/29 §6.3: the MCP server (v1: read tools over API keys). */
@Module({ controllers: [McpController] })
export class McpModule {}
