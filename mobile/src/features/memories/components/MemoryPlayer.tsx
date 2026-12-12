import { useEvent } from 'expo';
import { useVideoPlayer, VideoView, type VideoSourceObject } from 'expo-video';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, AppState, Modal, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isPrivateMediaSessionOpen, subscribeToPrivateMediaGeneration } from '@/shared/media/privateMediaLifecycle';
import { isProtectedAssetError } from '@/shared/media/protectedAssetTypes';
import { colors, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { useVisibleEffect } from '../hooks/useVisibleEffect';
import { preparePlayback } from '../playback';
import type { TripMemory } from '../types';
import { MemoryArtwork, MemoryAttribution } from './MemoryPresentation';

export function MemoryPlayer({ memory, onClose }: { memory: TripMemory; onClose: () => void }) {
  const { id, trip_id: tripId } = memory;
  const { width } = useWindowDimensions();
  const [requested, setRequested] = useState(true);
  const [source, setSource] = useState<VideoSourceObject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resumeAt, setResumeAt] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const recoveryAttempted = useRef(false);
  const mediaOpen = useSyncExternalStore(subscribeToPrivateMediaGeneration, isPrivateMediaSessionOpen);

  useVisibleEffect(useCallback(() => {
    const controller = new AbortController();
    activeRequest.current = controller;
    recoveryAttempted.current = false;
    setResumeAt(0);
    setError(null);
    void preparePlayback(tripId, id, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setSource(value);
      },
      (failure) => {
        if (controller.signal.aborted || (isProtectedAssetError(failure) && failure.kind === 'cancelled')) return;
        setError(isProtectedAssetError(failure) ? failure.message : 'The video could not be loaded.');
        setRequested(false);
      },
    );
    return () => {
      controller.abort();
      activeRequest.current = null;
      setSource(null);
    };
  }, [id, tripId]), requested && mediaOpen);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setRequested(false);
    });
    return () => subscription.remove();
  }, []);

  const handleNativeFailure = async (failedSource: VideoSourceObject, position: number) => {
    const controller = activeRequest.current;
    if (!controller || controller.signal.aborted) return;
    setSource(null);

    let message = 'The video could not be played. Check your connection and try again.';
    if (!recoveryAttempted.current) {
      recoveryAttempted.current = true;
      try {
        const renewed = await preparePlayback(tripId, id, controller.signal);
        if (controller.signal.aborted) return;
        // An expired access token can fail a later AVPlayer range request. A
        // fresh source retries that request with the rotated credential.
        if (renewed.headers?.Authorization !== failedSource.headers?.Authorization) {
          setResumeAt(position);
          setSource(renewed);
          return;
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (isProtectedAssetError(failure)) message = failure.message;
      }
    }

    setError(message);
    setRequested(false);
  };

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={styles.screen}>
        <Text accessibilityRole="header" style={styles.title}>{memory.title}</Text>
        <View style={styles.stage}>
          {source && mediaOpen ? (
            <NativeMemoryVideo
              source={source}
              memory={memory}
              width={width}
              resumeAt={resumeAt}
              onFailure={(position) => void handleNativeFailure(source, position)}
            />
          ) : (
            <>
              <MemoryArtwork memory={memory} width={width} height={width * 9 / 16} />
              {requested && mediaOpen ? <ActivityIndicator accessibilityLabel="Loading video" color={colors.primary} /> : null}
            </>
          )}
        </View>
        <View style={styles.footer}>
          <MemoryAttribution music={memory.music} />
          {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
          {!requested && !source ? (
            <Button title={error ? 'Try playback again' : 'Play video'} disabled={!mediaOpen} onPress={() => setRequested(true)} />
          ) : null}
          <Button title="Done" variant="secondary" onPress={onClose} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function NativeMemoryVideo({ source, memory, width, resumeAt, onFailure }: {
  source: VideoSourceObject;
  memory: TripMemory;
  width: number;
  resumeAt: number;
  onFailure: (position: number) => void;
}) {
  const player = useVideoPlayer(source, (instance) => {
    instance.staysActiveInBackground = false;
    instance.allowsExternalPlayback = false;
    if (!resumeAt) instance.play();
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [firstFrame, setFirstFrame] = useState(false);
  const recoverySeeked = useRef(false);
  const reportedError = useRef(false);

  useEffect(() => {
    if (status === 'readyToPlay' && resumeAt > 0 && !recoverySeeked.current) {
      recoverySeeked.current = true;
      player.seekBy(resumeAt - player.currentTime);
      player.play();
    }
    if (status === 'error' && !reportedError.current) {
      reportedError.current = true;
      onFailure(player.currentTime);
    }
  }, [onFailure, player, resumeAt, status]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') player.pause();
    });
    const unsubscribe = subscribeToPrivateMediaGeneration(() => {
      if (!isPrivateMediaSessionOpen()) player.pause();
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, [player]);

  const height = width * 9 / 16;

  return (
    <View style={styles.video}>
      <VideoView
        player={player}
        nativeControls
        fullscreenOptions={{ enable: false }}
        contentFit="contain"
        style={StyleSheet.absoluteFill}
        onFirstFrameRender={() => setFirstFrame(true)}
      />
      {!firstFrame ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.poster]}>
          <MemoryArtwork memory={memory} width={width} height={height} />
          <ActivityIndicator accessibilityLabel="Loading video" color={colors.background} style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  title: { ...typography.heading, color: colors.text, padding: spacing.md },
  stage: { flex: 1, gap: spacing.md, justifyContent: 'center', backgroundColor: colors.viewerBackground },
  video: { flex: 1 },
  poster: { justifyContent: 'center' },
  footer: { gap: spacing.sm, padding: spacing.md },
  error: { ...typography.body, color: colors.danger },
});
