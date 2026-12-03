import type { EngineTransport } from '../../../../shared/engines.ts'
import type { LocalTransport } from '../types.ts'
import { acpTransport } from './acp.ts'
import { codexTransport } from './codex.ts'

export const localTransports: Record<EngineTransport, LocalTransport> = {
  acp: acpTransport, 'codex-app-server': codexTransport,
}
