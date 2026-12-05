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

export function isNodeCapacity(value) {
  return value === null || (Number.isSafeInteger(value) && value >= 0)
}

async function nodeConfig(nodeId, key, patch, options) {
  const response = await request(`/nodes/${encodeURIComponent(nodeId)}/${key}`, {
    ...(patch === undefined ? {} : { method: 'PATCH', body: wrapBody(key, patch, options) }),
    includeMetadata: true,
  })
  return {
    value: response.data?.[key],
    revision: response.metadata?.revision ?? null,
    restartRequired: response.metadata?.restart_required === true,
  }
}

export const getNodeSettings = (nodeId) => nodeConfig(nodeId, 'node_settings')
export const getNodeCapabilities = (nodeId) => nodeConfig(nodeId, 'node_capabilities')
export const patchNodeSettings = (nodeId, patch, options) => nodeConfig(nodeId, 'node_settings', patch, options)

export async function patchNodeCapabilities(nodeId, patch, options) {
  const editable = Object.fromEntries(Object.entries(patch).map(([name, policy]) => {
    const { supported, ...fields } = policy
    if (Object.hasOwn(fields, 'capacity') && !isNodeCapacity(fields.capacity)) {
      throw new TypeError(`Invalid node capability capacity: ${name}`)
    }
    return [name, fields]
  }))
  return nodeConfig(nodeId, 'node_capabilities', editable, options)
}
