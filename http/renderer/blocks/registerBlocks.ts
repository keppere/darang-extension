import { createElement, lazy } from 'react';
import { Send } from 'lucide-react';
import type { RendererContext } from '@host/renderer/lifecycle';

const LazyRequestBlock = lazy(() =>
  import('./RequestBlock').then(({ RequestBlock }) => ({ default: RequestBlock }))
);
const LazyWidgetRequestEditor = lazy(() =>
  import('./WidgetRequestEditor').then(({ WidgetRequestEditor }) => ({
    default: WidgetRequestEditor
  }))
);

/** Saved requests in the documents of other extensions. Their ids are in those documents: they never change. */
export function registerBlocks(ctx: RendererContext): void {
  ctx.notebookBlocks.register({
    id: 'request',
    title: 'HTTP request',
    description: 'Send a saved request and see its reply',
    keywords: ['http', 'request', 'api', 'rest', 'send'],
    icon: () => createElement(Send, { size: 14 }),
    component: LazyRequestBlock
  });
  ctx.widgetSources.register({
    id: 'request',
    label: 'HTTP request',
    editor: LazyWidgetRequestEditor,
    read: async (config, options) =>
      (await import('./readWidgetRows')).readWidgetRows(config, options)
  });
}
