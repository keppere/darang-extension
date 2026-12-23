import type { DialectConnectionUi } from '@host/renderer/dialects';
import { createNetworkSections } from '@host/renderer/connectionDialog';
import { manifest } from '../manifest';
import { RedisAdvancedFields, redisCredentialHints, RedisModeFields } from './SentinelFields';

const sections = createNetworkSections({
  AuthFields: RedisModeFields,
  AdvancedFields: RedisAdvancedFields,
  credentials: redisCredentialHints
});

export const redisConnectionUi: DialectConnectionUi = {
  meta: {
    label: manifest.label,
    blurb: 'In-memory store · 6379',
    primaryLabel: 'Save and connect'
  },
  sections: [...sections]
};
