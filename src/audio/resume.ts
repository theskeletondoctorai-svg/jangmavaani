// WebKit enters 'interrupted' after a phone call or a trip to the background.
export function needsAudioResume(state: string): boolean {
  return state === 'suspended' || state === 'interrupted';
}
