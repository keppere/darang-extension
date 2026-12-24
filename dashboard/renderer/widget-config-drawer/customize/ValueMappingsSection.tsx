import type { ValueMapping } from '@shared/types/query.types';
import { AccordionSection } from '../AccordionSection';
import { ValueMappingsEditor } from '../options';

interface ValueMappingsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  mappings: ValueMapping[];
  setMappings: (mappings: ValueMapping[]) => void;
}

export function ValueMappingsSection({
  isOpen,
  onToggle,
  mappings,
  setMappings
}: ValueMappingsSectionProps) {
  const title = mappings.length > 0 ? `Value mappings (${mappings.length})` : 'Value mappings';
  return (
    <AccordionSection title={title} isOpen={isOpen} onToggle={onToggle}>
      <ValueMappingsEditor mappings={mappings} setMappings={setMappings} />
    </AccordionSection>
  );
}
