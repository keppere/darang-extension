import type { DialectConnectionUi } from '@host/renderer/dialects';
import { createNetworkSections } from '@host/renderer/connectionDialog';
import { manifest } from '../manifest';
import {
  MongoAdvancedFields,
  MongoSecurityFields,
  MongoServerFields,
  mongoCredentialHints
} from './MongoConnectionFields';

export const mongoConnectionUi: DialectConnectionUi = {
  meta: {
    label: manifest.label,
    blurb: 'Document store · 27017',
    primaryLabel: 'Save and connect'
  },
  sections: [
    ...createNetworkSections({
      AuthFields: MongoServerFields,
      SecurityFields: MongoSecurityFields,
      AdvancedFields: MongoAdvancedFields,
      credentials: mongoCredentialHints
    })
  ]
};
