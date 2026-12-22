import { DialectId } from '@shared/types/connection.types';
import { ConnectionCapabilities } from '@host/shared/dialects/connection';

declare function getConnectionCapabilities(dialect: DialectId): ConnectionCapabilities;

export { getConnectionCapabilities as g };
