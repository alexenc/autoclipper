import { audioEnergy } from './audio_energy.js';
import { gameAction } from './game_action.js';
import type { Detector } from './base.js';
import { sceneCuts } from './scene_cuts.js';
import { scoreboardOcr } from './scoreboard_ocr.js';
import { transcriptDetector } from './transcript.js';

/** Implemented detectors. Profile entries without an implementation are skipped with a notice. */
export const DETECTORS: Record<string, Detector> = {
  [audioEnergy.name]: audioEnergy,
  [transcriptDetector.name]: transcriptDetector,
  [sceneCuts.name]: sceneCuts,
  [scoreboardOcr.name]: scoreboardOcr,
  [gameAction.name]: gameAction,
};

/** Short labels for UI chips / reasons. */
export const DETECTOR_LABELS: Record<string, string> = {
  audio_energy: 'audio',
  transcript: 'speech',
  scene_cuts: 'cuts',
  scoreboard_ocr: 'score',
  chat_rate: 'chat',
  game_action: 'action',
};
