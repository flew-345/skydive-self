// R2 counted a screen-only local commit as well as a voice commit.
// Keep this behavior during the structural migration, including the last
// image attachment rule. This is not a DeepSeek step or total task limit.
export const SESSION_TURNS = 8

export function atCapacity({localEndpoint, autoVad, turnCount}) {
  return (localEndpoint || autoVad) && turnCount >= SESSION_TURNS
}
