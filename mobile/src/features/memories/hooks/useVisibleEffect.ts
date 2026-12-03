import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { useAppForegroundEffect } from '@/shared/hooks/useAppForegroundEffect';

export function useVisibleEffect(start: () => () => void, enabled = true): void {
  const focused = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  const pause = useCallback(() => {
    stop.current?.();
    stop.current = null;
  }, []);
  const resume = useCallback(() => {
    if (focused.current && enabled && !stop.current) {
      stop.current = start();
    }
  }, [enabled, start]);

  useAppForegroundEffect(resume);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    if (AppState.currentState === 'active' || AppState.currentState === null) {
      resume();
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') pause();
    });
    return () => {
      focused.current = false;
      subscription.remove();
      pause();
    };
  }, [pause, resume]));
}
