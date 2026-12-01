/**
 * The motion styles a guest can pick. The operator turns styles on and off for the event.
 * Motion stays small around faces: big motion is where faces drift. mischief reads the
 * prompt as motion, so it never describes what the photo already shows.
 */

export interface MotionStyle {
  /** Stable id, stored with each guest. */
  id: string;
  /** What the guest sees on the kiosk button. */
  label: string;
  prompt: string;
}

export const STYLES: readonly MotionStyle[] = [
  { id: "wave", label: "Wave and smile", prompt: "The guest smiles and waves at the camera with one hand, small natural motion. The camera stays still." },
  { id: "confetti", label: "Confetti", prompt: "Colourful paper confetti falls gently through the frame in front of and around the guest, who smiles. The camera stays still." },
  { id: "orbit", label: "Slow orbit", prompt: "The camera orbits slowly a few degrees around the guest, the background shifts with gentle parallax, the guest holds still and smiles." },
  { id: "breeze", label: "Breeze", prompt: "A warm breeze moves hair and clothes, the guest blinks and smiles softly. The camera stays still." },
  { id: "lights", label: "Party lights", prompt: "Warm coloured party lights sweep slowly across the scene, the guest turns their head slightly toward the camera and smiles. The camera stays still." },
  { id: "bubbles", label: "Bubbles", prompt: "Soap bubbles drift up past the guest, catching rainbow light, and the guest glances up at them with a smile. The camera stays still." },
] as const;

export const DEFAULT_STYLES = ["wave", "confetti", "orbit", "breeze"] as const;

export function findStyle(id: string): MotionStyle | undefined {
  return STYLES.find((s) => s.id === id);
}
