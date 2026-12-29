import type { Change, Commit } from './commit.ts'

// Moving a record from one scout to another, however it was decided: the Head reassigning it, a
// handoff being accepted, or an exchange. One place, so a transfer always does the same things.

export type Movable = 'track' | 'campus' | 'objective'
export const MOVABLE_TABLE: Record<Movable, string> = { track: 'scout_tracks', campus: 'campus_relationships', objective: 'scout_objectives' }

/** Everything that follows once the owner has changed. Call after the statement that changed it. */
export function afterMove(commit: Commit, kind: Movable, id: number, from: string | null, to: string | null, keepRequest?: number): Commit {
  const gate = commit.gate
  if (kind !== 'objective') {
    const column = kind === 'track' ? 'track_id' : 'campus_id'
    // Open next steps go with it. With no new scout, they wait with whoever moved it.
    commit.and(
      `UPDATE scout_tasks SET owner_email = ?, version = version + 1 WHERE ${column} = ? AND done_at IS NULL AND ${from ? 'owner_email = ?' : '? IS NULL'} AND ${gate}`,
      [to ?? commit.actor, id, from],
    )
    if (kind === 'track') {
      commit.and(
        `UPDATE scout_opportunities SET owner_email = ?, version = version + 1 WHERE track_id = ? AND status NOT IN ('connected', 'closed') AND ${from ? 'owner_email = ?' : '? IS NULL'} AND ${gate}`,
        [to ?? commit.actor, id, from],
      )
      if (to) commit.and(`DELETE FROM scout_collaborators WHERE track_id = ? AND email = ? AND ${gate}`, [id, to])
    } else if (to) commit.and(`DELETE FROM campus_scouts WHERE relationship_id = ? AND email = ? AND ${gate}`, [id, to])
  }
  const requestColumn = `${kind}_id`
  const swapColumn = kind === 'objective' ? null : `swap_${kind}_id`
  // Any other transfer someone had asked for is about an owner who no longer has it.
  commit.and(
    `UPDATE scout_requests SET status = 'expired', version = version + 1, updated_at = datetime('now')
     WHERE type IN ('handoff', 'exchange') AND status = 'open' AND id IS NOT ? AND (${requestColumn} = ?${swapColumn ? ` OR ${swapColumn} = ?` : ''}) AND ${gate}`,
    [keepRequest ?? null, id, ...(swapColumn ? [id] : [])],
  )
  return commit.notify([to], 'assigned', kind, id).notify([from], 'moved', kind, id)
}

export const ownerChange = (kind: Movable, id: number, from: string | null, to: string | null, reason = ''): Change => ({
  entity: kind,
  id,
  ...(kind === 'track' && { trackId: id }),
  action: 'owner',
  from: from ?? '',
  to: to ?? '',
  reason,
})
