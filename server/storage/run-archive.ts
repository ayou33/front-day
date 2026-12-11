export function archivedRunParentSql(alias: string, includeIteration = true) {
  return `EXISTS (
    SELECT 1 FROM configs AS owner WHERE ((owner.kind = 'projects' AND owner.id = ${alias}.project_id)
      ${includeIteration ? `OR (owner.kind = 'iterations' AND owner.id = ${alias}.iteration_id)` : ''})
      AND json_extract(owner.json, '$.archivedAt') IS NOT NULL
  )`
}
