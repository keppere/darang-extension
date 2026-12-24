import { useId, type ReactNode } from 'react';

export function PlanSection({
  testId,
  title,
  children
}: {
  readonly testId: string;
  readonly title: string;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      data-testid={testId}
      aria-labelledby={headingId}
      className="flex flex-col gap-2 text-xs"
    >
      <h3 id={headingId} className="text-text-primary m-0 text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}
