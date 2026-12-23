import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type { AIToolDomainMeta } from '@shared/types/ai.types';

export type { AiSettableSetting } from '@shared/ai/settingsAllowlist';

export type ExtensionActionRiskTier = 'safe' | 'write' | 'destructive';

/** Process-neutral schema specification contributed by an extension action. */
export interface ExtensionActionSpec<Domain extends string = string> {
  readonly domain: Domain;
  readonly params: LiteSchema;
  readonly check?: (action: Record<string, unknown>) => string[];
  /** Risk tier for non-SQL extension actions (`write` when omitted). */
  readonly riskTier?: ExtensionActionRiskTier;
  readonly approvalReason?: string;
}

/** Process-neutral prompt tool description contributed by an extension to the AI agent prompt. */
export interface ExtensionAIPromptTool<Ctx = never, Domain extends string = string> {
  readonly name: string;
  readonly domain: Domain;
  describeActions(): string;
  buildContextLines?(appContext: Ctx): string[];
}

/** Bundle of AI schema, domain metadata, and prompt fragment exported from `shared/index.ts`. */
export interface ExtensionAiContribution<
  Ctx = never,
  Domain extends string = string,
  ActionName extends string = string
> {
  readonly domain: AIToolDomainMeta & { readonly id: Domain };
  readonly actions: Readonly<Record<ActionName, ExtensionActionSpec<Domain>>>;
  readonly promptTool: ExtensionAIPromptTool<Ctx, Domain>;
}
