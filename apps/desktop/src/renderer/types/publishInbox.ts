import type { StationInfo, StationProblem } from './stations';

export interface PublishInboxVideoMeta {
  path: string;
  sha256?: string;
  duration_seconds?: number | null;
  width_px?: number | null;
  height_px?: number | null;
  fps?: number | null;
  video_codec?: string;
  audio_codec?: string;
}

export interface PublishInboxDraft {
  publish_status?: 'draft' | 'pending_manual_checks' | 'blocked' | 'ready';
  platform?: string;
  workflow?: string;
  generated_at?: string;
  primary_title: string;
  introduction: string;
  hashtags: string[];
  platform_titles?: Record<string, string>;
  platform_hashtags?: Record<string, string[]>;
  video: PublishInboxVideoMeta;
  cover_path?: string;
  platform_covers?: Record<string, string>;
}

export interface PublishInboxStationStatus {
  station_id: string;
  station_name: string;
  status: 'todo' | 'doing' | 'done' | 'invalid';
  detail: string;
  waiting?: 'user' | 'ai';
}

export interface PublishInboxItem {
  id: string;
  label: string;
  source_kind: 'bundle' | 'local-video' | 'folder';
  source_path: string;
  created_at: string;
  updated_at: string;
  draft: PublishInboxDraft;
  video_bytes: number;
  video_url: string;
  cover_url: string;
  stations: PublishInboxStationStatus[];
}

export interface PublishInboxListResponse {
  inbox_dir: string;
  items: PublishInboxItem[];
  upload_stations: { id: string; name: string; version: string }[];
}

export interface PublishInboxStationInfo extends StationInfo {
  inbox_status?: PublishInboxStationStatus | null;
}

export interface PublishInboxStationsResponse {
  inbox_id: string;
  stations: PublishInboxStationInfo[];
  problems: StationProblem[];
}
