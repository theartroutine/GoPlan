import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeApiError } from '@/shared/api/errors';
import { createMemory, getMemoryPhotoLimits } from '../api';
import { getMemoryCreationError } from '../createMemoryInput';
import type { CreateMemoryInput, MemoryPhotoLimits, TripMemory } from '../types';
import { useVisibleEffect } from './useVisibleEffect';

export function useCreateMemory(tripId: string, onCreated: (memory: TripMemory) => void) {
  const [limits, setLimits] = useState<MemoryPhotoLimits | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<ReturnType<typeof getMemoryCreationError> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const optionsRequest = useRef<AbortController | null>(null);
  const submission = useRef<AbortController | null>(null);

  const loadOptions = useCallback(() => {
    optionsRequest.current?.abort();
    const controller = new AbortController();
    optionsRequest.current = controller;
    setOptionsError(null);
    void getMemoryPhotoLimits(tripId, controller.signal).then(
      (photoLimits) => {
        if (!controller.signal.aborted) setLimits(photoLimits);
      },
      (error) => {
        if (!controller.signal.aborted) setOptionsError(normalizeApiError(error).message);
      },
    );
  }, [tripId]);

  useVisibleEffect(useCallback(() => {
    loadOptions();
    return () => optionsRequest.current?.abort();
  }, [loadOptions]));

  useEffect(() => () => submission.current?.abort(), []);

  const submit = async (input: CreateMemoryInput) => {
    if (submission.current) return;
    const controller = new AbortController();
    submission.current = controller;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const memory = await createMemory(tripId, input, controller.signal);
      if (!controller.signal.aborted) onCreated(memory);
    } catch (error) {
      if (!controller.signal.aborted) setSubmitError(getMemoryCreationError(error));
    } finally {
      submission.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  };

  return {
    limits, optionsError, submitError, submitting, submit,
    retryOptions: loadOptions,
  };
}
