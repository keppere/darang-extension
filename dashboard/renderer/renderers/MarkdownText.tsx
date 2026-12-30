import { Fragment, useMemo, type ReactNode } from 'react';
import { lexer, type Token, type Tokens } from 'marked';

/** The only links that stay: web and mail. Anything else is shown as its text. */
const ALLOWED_LINK = /^(?:https?|mailto):/i;

/**
 * Markdown as elements, never as HTML: the text can be a value of a query, so tags in it are shown as they were typed,
 * and an image is its description (loading one would tell its server that the dashboard is open).
 */
export function MarkdownText({ text }: { text: string }) {
  const tokens = useMemo(() => lexer(text, { gfm: true, breaks: true }), [text]);
  return <div className="ai-prose">{renderTokens(tokens)}</div>;
}

function renderTokens(tokens: readonly Token[] | undefined): ReactNode {
  return tokens?.map((token, i) => <Fragment key={i}>{renderToken(token)}</Fragment>);
}

function renderToken(token: Token): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const Heading = `h${Math.min(token.depth, 4)}` as 'h1' | 'h2' | 'h3' | 'h4';
      return <Heading>{renderTokens(token.tokens)}</Heading>;
    }
    case 'paragraph':
      return <p>{renderTokens(token.tokens)}</p>;
    case 'strong':
      return <strong>{renderTokens(token.tokens)}</strong>;
    case 'em':
      return <em>{renderTokens(token.tokens)}</em>;
    case 'del':
      return <del>{renderTokens(token.tokens)}</del>;
    case 'codespan':
      return <code>{token.text}</code>;
    case 'code':
      return (
        <pre>
          <code>{token.text}</code>
        </pre>
      );
    case 'blockquote':
      return <blockquote>{renderTokens(token.tokens)}</blockquote>;
    case 'hr':
      return <hr />;
    case 'br':
      return <br />;
    case 'list':
      return <MarkdownList list={token as Tokens.List} />;
    case 'table':
      return <MarkdownTable table={token as Tokens.Table} />;
    case 'link':
      return ALLOWED_LINK.test(token.href) ? (
        <a href={token.href} target="_blank" rel="noreferrer">
          {renderTokens(token.tokens)}
        </a>
      ) : (
        renderTokens(token.tokens)
      );
    case 'image':
      return token.text;
    default:
      return 'tokens' in token && token.tokens
        ? renderTokens(token.tokens)
        : 'text' in token
          ? token.text
          : token.raw;
  }
}

function MarkdownList({ list }: { list: Tokens.List }) {
  const items = list.items.map((item, i) => (
    <li key={i}>
      {item.task && (item.checked ? '☑ ' : '☐ ')}
      {renderTokens(item.tokens.filter(token => token.type !== 'checkbox'))}
    </li>
  ));
  return list.ordered ? <ol start={Number(list.start) || 1}>{items}</ol> : <ul>{items}</ul>;
}

function MarkdownTable({ table }: { table: Tokens.Table }) {
  return (
    <table>
      <thead>
        <tr>
          {table.header.map((cell, i) => (
            <th key={i}>{renderTokens(cell.tokens)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, i) => (
              <td key={i}>{renderTokens(cell.tokens)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
