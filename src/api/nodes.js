import { request, wrapBody } from './client'
import { buildQuery, normalizeList } from './pagination'

export async function listNodes(filter) {
  const response = await request(`/nodes${buildQuery(filter)}`, { includeMetadata: true })
  const list = normalizeList(response.data, 'nodes')
  return { ...list, settings: response.data?.settings ?? {}, revision: response.metadata?.revision ?? null }
}

export async function getNode(nodeId) {
  const response = await request(`/nodes/${encodeURIComponent(nodeId)}`, { includeMetadata: true })
  return { node: response.data?.node, revision: response.metadata?.revision ?? null }
}

export async function patchNode(nodeId, patch, options) {
  const capabilities = patch?.capabilities
  if (capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)) {
    patch = {
      ...patch,
      capabilities: Object.fromEntries(Object.entries(capabilities).map(([name, policy]) => {
        if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return [name, policy]
        const { supported, ...editablePolicy } = policy
        return [name, editablePolicy]
      })),
    }
  }
  const response = await request(`/nodes/${encodeURIComponent(nodeId)}`, {
    method: 'PATCH',
    body: wrapBody('node', patch, options),
    includeMetadata: true,
  })
  return {
    node: response.data?.node,
    revision: response.metadata?.revision ?? null,
    restartRequired: response.metadata?.restart_required === true,
  }
}
