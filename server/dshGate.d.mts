export interface CompiledGateRules {
  offLimits: string[];
  executableExt: Set<string>;
  commandRules: { why: string; re: RegExp }[];
  installRules: { why: string; re: RegExp }[];
  outboundRules: { why: string; re: RegExp }[];
}
export declare const name: string;
export declare function under(child: string, parent: string): boolean;
export declare function compileGateRules(config: unknown): CompiledGateRules;
export declare function gateFloorOf(rules: CompiledGateRules, toolName: string, args: unknown, cwd?: string): string;
export declare function gateOutboundOf(rules: CompiledGateRules, toolName: string, args: unknown): string;
export declare function apply(ctx: unknown, config: unknown): void;
