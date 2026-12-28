export const avatarAct = {
  currentActionPool: [] as string[],
  currentPickActions: [] as { name: string; triggers?: string[] }[],
  lastObservedAvatarModelId: "",
  lastActionAt: 0,
};
