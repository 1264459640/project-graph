export type MermaidDirection = "TD" | "TB" | "LR" | "RL" | "BT";
export type MermaidLineType = "solid" | "dashed" | "double";
type MermaidNodeShape = "rectangle" | "round" | "stadium" | "circle" | "rhombus" | "hexagon";

export type MermaidNodeModel = {
  kind: "node";
  id: string;
  label: string;
  shape: MermaidNodeShape;
  parentId: string | null;
  order: number;
};

export type MermaidContainerModel = {
  kind: "container";
  id: string;
  label: string;
  parentId: string | null;
  order: number;
};

export type MermaidGraphItem = MermaidNodeModel | MermaidContainerModel;

export type MermaidEdgeModel = {
  source: string;
  target: string;
  label: string;
  lineType: MermaidLineType;
  order: number;
};

export type MermaidGraphModel = {
  direction: MermaidDirection;
  items: MermaidGraphItem[];
  edges: MermaidEdgeModel[];
};

type ParsedNodeToken = {
  id: string;
  label?: string;
  shape: MermaidNodeShape;
  explicitLabel: boolean;
  end: number;
};

type ParsedEdgeOperator = {
  label: string;
  lineType: MermaidLineType;
  end: number;
};

const DIRECTIONS: ReadonlySet<string> = new Set(["TD", "TB", "LR", "RL", "BT"]);
const PRESENTATION_DIRECTIVES = new Set(["style", "linkstyle", "classdef", "class", "click", "direction"]);
const UNSUPPORTED_DIAGRAM_TYPES = new Set([
  "sequencediagram",
  "classdiagram",
  "statediagram",
  "statediagram-v2",
  "erdiagram",
  "gantt",
  "pie",
  "journey",
  "gitgraph",
  "mindmap",
  "timeline",
  "quadrantchart",
  "requirementdiagram",
  "c4context",
  "zenuml",
  "sankey-beta",
  "xychart-beta",
]);
const SHAPE_DEFINITIONS: Array<{
  opener: string;
  closer: string;
  shape: MermaidNodeShape;
  pairedDelimiter?: boolean;
  unwrap?: (content: string) => string;
}> = [
  { opener: "(((", closer: ")))", shape: "circle", pairedDelimiter: true },
  { opener: "((", closer: "))", shape: "circle", pairedDelimiter: true },
  { opener: "([", closer: "])", shape: "stadium" },
  { opener: "{{", closer: "}}", shape: "hexagon", pairedDelimiter: true },
  { opener: "[[", closer: "]]", shape: "rectangle", pairedDelimiter: true },
  { opener: "[(", closer: ")]", shape: "rectangle" },
  { opener: "(", closer: ")", shape: "round" },
  { opener: "{", closer: "}", shape: "rhombus" },
  { opener: ">", closer: "]", shape: "rectangle" },
  {
    opener: "[",
    closer: "]",
    shape: "rectangle",
    unwrap: (content) => {
      const trimmed = content.trim();
      if (
        trimmed.length >= 2 &&
        (trimmed[0] === "/" || trimmed[0] === "\\") &&
        (trimmed[trimmed.length - 1] === "/" || trimmed[trimmed.length - 1] === "\\")
      ) {
        return trimmed.slice(1, -1);
      }
      return content;
    },
  },
];
const UNLABELED_EDGE_OPERATORS: Array<{ pattern: RegExp; lineType: MermaidLineType }> = [
  { pattern: /-\.+->/y, lineType: "dashed" },
  { pattern: /={2,}>/y, lineType: "double" },
  { pattern: /-{2,}>/y, lineType: "solid" },
];
const LABELED_EDGE_OPERATORS: Array<{
  prefix: string;
  closingPattern: RegExp;
  lineType: MermaidLineType;
}> = [
  { prefix: "-.", closingPattern: /\.->/y, lineType: "dashed" },
  { prefix: "==", closingPattern: /={2,}>/y, lineType: "double" },
  { prefix: "--", closingPattern: /-{2,}>/y, lineType: "solid" },
];

function isWhitespace(character: string): boolean {
  return /\s/.test(character);
}

function skipWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length && isWhitespace(text[index])) {
    index++;
  }
  return index;
}

function decodeMermaidText(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/<br\s*\/?>/gi, "\n");
}

function isQuoteOpening(text: string, index: number): boolean {
  const character = text[index];
  if (character === '"') return true;
  if (character !== "'") return false;
  if (index === 0) return true;
  return /[\s[({|:=]/.test(text[index - 1]);
}

function parseQuotedText(text: string, start: number): { value: string; end: number } | undefined {
  const quote = text[start];
  if (quote !== '"' && quote !== "'") {
    return undefined;
  }
  let value = "";
  for (let index = start + 1; index < text.length; index++) {
    const character = text[index];
    if (character === "\\" && index + 1 < text.length) {
      value += text[index + 1];
      index++;
      continue;
    }
    if (character === quote) {
      return { value: decodeMermaidText(value), end: index + 1 };
    }
    value += character;
  }
  throw new Error("Mermaid 文本中的引号未闭合");
}

function parseLabel(raw: string): { label: string; explicit: boolean } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { label: "", explicit: false };
  }
  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const quoted = parseQuotedText(trimmed, 0);
    if (quoted && trimmed.slice(quoted.end).trim().length === 0) {
      return { label: quoted.value.trim(), explicit: true };
    }
  }
  return { label: decodeMermaidText(trimmed).trim(), explicit: true };
}

function stripLineComment(line: string): string {
  let quote: string | null = null;
  let escaped = false;
  let bracketDepth = 0;
  for (let index = 0; index < line.length - 1; index++) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (isQuoteOpening(line, index)) {
      quote = character;
      continue;
    }
    if (character === "[" || character === "(" || character === "{") {
      bracketDepth++;
      continue;
    }
    if (character === "]" || character === ")" || character === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (bracketDepth === 0 && character === "%" && line[index + 1] === "%") {
      return line.slice(0, index);
    }
  }
  return line;
}

function splitStatements(line: string): string[] {
  const statements: string[] = [];
  let quote: string | null = null;
  let escaped = false;
  let bracketDepth = 0;
  let start = 0;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (isQuoteOpening(line, index)) {
      quote = character;
      continue;
    }
    if (character === "[" || character === "(" || character === "{") {
      bracketDepth++;
      continue;
    }
    if (character === "]" || character === ")" || character === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (character === ";" && bracketDepth === 0) {
      statements.push(line.slice(start, index));
      start = index + 1;
    }
  }
  if (quote) {
    throw new Error("Mermaid 文本中的引号未闭合");
  }
  statements.push(line.slice(start));
  return statements;
}

function readIdentifier(text: string, start: number): { id: string; end: number } | undefined {
  let index = start;
  let id = "";
  while (index < text.length) {
    const character = text[index];
    const next = text[index + 1];
    if (
      isWhitespace(character) ||
      character === "[" ||
      character === "]" ||
      character === "(" ||
      character === ")" ||
      character === "{" ||
      character === "}" ||
      character === "|" ||
      character === '"' ||
      character === "'" ||
      character === ";" ||
      character === "<" ||
      character === ">" ||
      (character === "-" && (next === "-" || next === ".")) ||
      (character === "=" && (next === "=" || next === ">")) ||
      (character === ":" && next === ":")
    ) {
      break;
    }
    id += character;
    index++;
  }
  return id.length > 0 ? { id, end: index } : undefined;
}

function findClosingDelimiter(
  text: string,
  start: number,
  opener: string,
  closer: string,
): { content: string; end: number } {
  let quote: string | null = null;
  let escaped = false;
  let depth = 1;
  for (let index = start; index <= text.length - closer.length; index++) {
    const character = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (isQuoteOpening(text, index)) {
      quote = character;
      continue;
    }
    if (text.startsWith(closer, index) && depth === 1) {
      return { content: text.slice(start, index), end: index + closer.length };
    }
    if (opener !== closer && text.startsWith(opener, index)) {
      depth++;
      index += opener.length - 1;
    } else if (text.startsWith(closer, index)) {
      depth--;
      index += closer.length - 1;
    }
  }
  throw new Error(`Mermaid 节点标签缺少结束符 "${closer}"`);
}

function findPairedClosingDelimiter(
  text: string,
  start: number,
  opener: string,
  closer: string,
  delimiterLength: number,
): { content: string; end: number } {
  let quote: string | null = null;
  let escaped = false;
  let depth = delimiterLength;
  let contentEnd: number | undefined;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (isQuoteOpening(text, index)) {
      quote = character;
      continue;
    }
    if (character === opener) {
      depth++;
      continue;
    }
    if (character !== closer) continue;
    if (depth > delimiterLength) {
      depth--;
      continue;
    }
    contentEnd ??= index;
    depth--;
    if (depth === 0) {
      return { content: text.slice(start, contentEnd), end: index + 1 };
    }
  }
  throw new Error(`Mermaid 节点标签缺少结束符 "${closer.repeat(delimiterLength)}"`);
}

function consumeInlineClass(text: string, start: number): number {
  let index = skipWhitespace(text, start);
  while (text.startsWith(":::", index)) {
    index += 3;
    while (index < text.length && !isWhitespace(text[index]) && !text.startsWith(":::", index)) {
      index++;
    }
    index = skipWhitespace(text, index);
  }
  return index;
}

function parseNodeTokenAt(text: string, start: number): ParsedNodeToken | undefined {
  const identifier = readIdentifier(text, start);
  if (!identifier) return undefined;
  let index = skipWhitespace(text, identifier.end);
  let label: string | undefined;
  let shape: MermaidNodeShape = "rectangle";
  let explicitLabel = false;
  let hasShape = false;

  const definition = SHAPE_DEFINITIONS.find((candidate) => text.startsWith(candidate.opener, index));
  if (definition) {
    const openingLength = definition.opener.length;
    const bodyStart = index + openingLength;
    const closing = definition.pairedDelimiter
      ? findPairedClosingDelimiter(
          text,
          bodyStart,
          definition.opener[0],
          definition.closer[0],
          definition.opener.length,
        )
      : findClosingDelimiter(text, bodyStart, definition.opener, definition.closer);
    const rawContent = definition.unwrap ? definition.unwrap(closing.content) : closing.content;
    const parsedLabel = parseLabel(rawContent);
    label = parsedLabel.label;
    explicitLabel = parsedLabel.explicit;
    shape = definition.shape;
    hasShape = true;
    index = closing.end;
  } else {
    index = identifier.end;
  }

  const afterClass = consumeInlineClass(text, index);
  if (afterClass > index || hasShape) {
    index = afterClass;
  }
  return {
    id: identifier.id,
    label,
    shape,
    explicitLabel,
    end: index,
  };
}

function findUnquotedDelimiter(text: string, start: number, pattern: RegExp): RegExpExecArray | undefined {
  let quote: string | null = null;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (isQuoteOpening(text, index)) {
      quote = character;
      continue;
    }
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    if (match) return match;
  }
  return undefined;
}

function consumePipeLabel(text: string, start: number): { label: string; end: number } {
  const pipeStart = skipWhitespace(text, start);
  if (text[pipeStart] !== "|") {
    return { label: "", end: start };
  }
  const closingPipe = findUnquotedDelimiter(text, pipeStart + 1, /\|/y);
  if (!closingPipe) {
    throw new Error('Mermaid 连线标签缺少结束符 "|"');
  }
  return {
    label: parseLabel(text.slice(pipeStart + 1, closingPipe.index)).label,
    end: closingPipe.index + 1,
  };
}

function parseLabeledOperator(
  text: string,
  start: number,
  prefix: string,
  closingPattern: RegExp,
  lineType: MermaidLineType,
): ParsedEdgeOperator | undefined {
  if (!text.startsWith(prefix, start)) return undefined;
  const labelStart = start + prefix.length;
  const closing = findUnquotedDelimiter(text, labelStart, closingPattern);
  if (!closing) return undefined;
  return {
    label: parseLabel(text.slice(labelStart, closing.index)).label,
    lineType,
    end: closing.index + closing[0].length,
  };
}

function parseEdgeOperator(text: string, start: number): ParsedEdgeOperator | undefined {
  const index = skipWhitespace(text, start);
  for (const operator of UNLABELED_EDGE_OPERATORS) {
    operator.pattern.lastIndex = index;
    const match = operator.pattern.exec(text);
    if (!match) continue;
    const arrowEnd = match.index + match[0].length;
    const piped = consumePipeLabel(text, arrowEnd);
    return {
      label: piped.label,
      lineType: operator.lineType,
      end: piped.label ? piped.end : arrowEnd,
    };
  }

  for (const operator of LABELED_EDGE_OPERATORS) {
    const parsed = parseLabeledOperator(text, index, operator.prefix, operator.closingPattern, operator.lineType);
    if (parsed) return parsed;
  }
  return undefined;
}

function parseSubgraphHeader(content: string, anonymousIndex: number): { id: string; label: string } {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error("subgraph 缺少分组名称");
  }
  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const quoted = parseQuotedText(trimmed, 0);
    if (quoted && trimmed.slice(quoted.end).trim().length === 0) {
      return {
        id: `__mermaid_subgraph_${anonymousIndex}`,
        label: quoted.value.trim(),
      };
    }
  }
  const token = parseNodeTokenAt(trimmed, 0);
  if (!token || trimmed.slice(skipWhitespace(trimmed, token.end)).length > 0) {
    throw new Error(`无法解析 subgraph 声明: "${content.trim()}"`);
  }
  return {
    id: token.id,
    label: token.label || token.id,
  };
}

function isUnsupportedDiagramDeclaration(statement: string): boolean {
  const firstWord = statement.trim().split(/\s+/, 1)[0].toLowerCase();
  return UNSUPPORTED_DIAGRAM_TYPES.has(firstWord);
}

function registerItem(
  items: MermaidGraphItem[],
  itemById: Map<string, MermaidGraphItem>,
  token: ParsedNodeToken,
  parentId: string | null,
): void {
  const existing = itemById.get(token.id);
  if (existing) {
    if (token.explicitLabel) {
      existing.label = token.label ?? existing.label;
    }
    if (existing.kind === "node" && token.shape !== "rectangle") {
      existing.shape = token.shape;
    }
    return;
  }
  const item: MermaidNodeModel = {
    kind: "node",
    id: token.id,
    label: token.label || token.id,
    shape: token.shape,
    parentId,
    order: items.length,
  };
  items.push(item);
  itemById.set(item.id, item);
}

function parseChainStatement(
  statement: string,
  items: MermaidGraphItem[],
  itemById: Map<string, MermaidGraphItem>,
  edges: MermaidEdgeModel[],
  parentId: string | null,
): void {
  const first = parseNodeTokenAt(statement, 0);
  if (!first) {
    throw new Error(`无法解析 Mermaid 语句: "${statement.trim()}"`);
  }
  registerItem(items, itemById, first, parentId);
  let sourceId = first.id;
  let cursor = skipWhitespace(statement, first.end);
  while (cursor < statement.length) {
    const operator = parseEdgeOperator(statement, cursor);
    if (!operator) {
      throw new Error(`无法解析 Mermaid 连线语法: "${statement.slice(cursor).trim()}"`);
    }
    const targetStart = skipWhitespace(statement, operator.end);
    const target = parseNodeTokenAt(statement, targetStart);
    if (!target) {
      throw new Error(`Mermaid 连线缺少目标节点: "${statement.trim()}"`);
    }
    registerItem(items, itemById, target, parentId);
    edges.push({
      source: sourceId,
      target: target.id,
      label: operator.label,
      lineType: operator.lineType,
      order: edges.length,
    });
    sourceId = target.id;
    cursor = skipWhitespace(statement, target.end);
  }
}

export function parseMermaidFlowchart(text: string): MermaidGraphModel {
  const items: MermaidGraphItem[] = [];
  const itemById = new Map<string, MermaidGraphItem>();
  const edges: MermaidEdgeModel[] = [];
  const containerStack: MermaidContainerModel[] = [];
  let direction: MermaidDirection = "TD";
  let headerSeen = false;
  let statementSeen = false;
  let anonymousSubgraphIndex = 0;

  const sourceLines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  for (const rawLine of sourceLines) {
    const withoutComment = stripLineComment(rawLine).trim();
    if (!withoutComment || withoutComment.startsWith("```")) {
      continue;
    }
    for (const rawStatement of splitStatements(withoutComment)) {
      const statement = rawStatement.trim();
      if (!statement) continue;

      const headerMatch = /^(graph|flowchart)(?:\s+([A-Za-z]{2}))?$/i.exec(statement);
      if (headerMatch) {
        if (statementSeen) {
          throw new Error("Mermaid 图声明必须位于其他语句之前");
        }
        if (headerSeen) {
          throw new Error("Mermaid 文本只能包含一个图声明");
        }
        const requestedDirection = headerMatch[2]?.toUpperCase() ?? "TD";
        if (!DIRECTIONS.has(requestedDirection)) {
          throw new Error(`不支持的 Mermaid 方向: ${requestedDirection}`);
        }
        direction = requestedDirection as MermaidDirection;
        headerSeen = true;
        continue;
      }

      if (!headerSeen && isUnsupportedDiagramDeclaration(statement)) {
        throw new Error(`不支持的 Mermaid 图表类型: ${statement.split(/\s+/, 1)[0]}`);
      }

      const directive = statement.split(/\s+/, 1)[0].toLowerCase();
      if (PRESENTATION_DIRECTIVES.has(directive)) {
        continue;
      }

      const subgraphMatch = /^subgraph(?:\s+|$)(.*)$/i.exec(statement);
      if (subgraphMatch) {
        statementSeen = true;
        const parsed = parseSubgraphHeader(subgraphMatch[1], anonymousSubgraphIndex++);
        if (itemById.has(parsed.id)) {
          throw new Error(`Mermaid 分组标识重复或与节点冲突: ${parsed.id}`);
        }
        const parentId = containerStack.at(-1)?.id ?? null;
        const container: MermaidContainerModel = {
          kind: "container",
          id: parsed.id,
          label: parsed.label,
          parentId,
          order: items.length,
        };
        items.push(container);
        itemById.set(container.id, container);
        containerStack.push(container);
        continue;
      }

      if (/^end$/i.test(statement)) {
        statementSeen = true;
        if (containerStack.length === 0) {
          throw new Error("Mermaid 文本存在多余的 end");
        }
        containerStack.pop();
        continue;
      }

      statementSeen = true;
      parseChainStatement(statement, items, itemById, edges, containerStack.at(-1)?.id ?? null);
    }
  }

  if (containerStack.length > 0) {
    const unclosed = containerStack.map((container) => container.label).join("、");
    throw new Error(`subgraph 未闭合，缺少结束语句 end: ${unclosed}`);
  }

  return { direction, items, edges };
}
