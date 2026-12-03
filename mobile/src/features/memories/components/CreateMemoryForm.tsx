import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PhotoGrid } from '@/features/photos/components/PhotoGrid';
import { useTripPhotos } from '@/features/photos/hooks/useTripPhotos';
import { useTripPhotoScope } from '@/features/photos/hooks/useTripPhotoScope';
import { isPrivateMediaSessionOpen, subscribeToPrivateMediaGeneration } from '@/shared/media/privateMediaLifecycle';
import { colors, radii, spacing, typography } from '@/shared/theme/tokens';
import { Button } from '@/shared/ui/Button';
import { Screen } from '@/shared/ui/Screen';
import { TextField } from '@/shared/ui/TextField';
import { buildMemoryInput, MEMORY_TITLE_MAX_LENGTH } from '../createMemoryInput';
import { useCreateMemory } from '../hooks/useCreateMemory';
import type { MemorySourceMode, TripMemory } from '../types';

export function CreateMemoryForm({ tripId, onClose, onCreated }: {
  tripId: string;
  onClose: () => void;
  onCreated: (memory: TripMemory) => void;
}) {
  const form = useCreateMemory(tripId, onCreated);
  const [mode, setMode] = useState<MemorySourceMode>('manual');
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const input = buildMemoryInput(form.optionsError ? null : form.limits, title, mode, selected);
  const close = () => { if (!form.submitting) onClose(); };
  const limits = form.limits;

  const fields = (
    <View style={styles.fields}>
      <Text accessibilityRole="header" style={styles.heading}>New memory video</Text>
      <View style={styles.segment}>
        {([{ value: 'manual', label: 'Choose photos' }, { value: 'auto', label: 'Let GoPlan pick' }] as const).map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: mode === option.value, disabled: form.submitting }}
            disabled={form.submitting}
            onPress={() => setMode(option.value)}
            style={[styles.option, mode === option.value && styles.selected]}
          >
            <Text style={mode === option.value ? styles.selectedLabel : styles.label}>{option.label}</Text>
          </Pressable>
        ))}
      </View>
      <TextField
        label="Title (optional)"
        accessibilityLabel="Title (optional)"
        value={title}
        onChangeText={setTitle}
        maxLength={MEMORY_TITLE_MAX_LENGTH}
        editable={!form.submitting}
        error={form.submitError?.fieldErrors?.title}
      />
      {limits && !form.optionsError ? (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {mode === 'manual'
            ? `${selected.length} of ${limits.min}–${limits.max} selected`
            : `GoPlan picks up to ${limits.auto_pick} photos from this trip.`}
        </Text>
      ) : null}
      {form.optionsError ? (
        <View style={styles.fields}>
          <Text style={styles.error}>{form.optionsError}</Text>
          <Button title="Retry loading options" variant="secondary" onPress={form.retryOptions} />
        </View>
      ) : null}
      {!limits && !form.optionsError ? <ActivityIndicator accessibilityLabel="Loading photo limits" color={colors.primary} /> : null}
      {form.submitError ? (
        <View accessibilityLiveRegion="polite" style={styles.fields}>
          {form.submitError.quota ? <Text style={styles.label}>Render limit reached</Text> : null}
          <Text style={styles.error}>{form.submitError.message}</Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <Modal visible presentationStyle="pageSheet" onRequestClose={close} allowSwipeDismissal={!form.submitting}>
      <Screen footer={(
        <>
          <Button title="Create memory" loading={form.submitting} disabled={!input} onPress={() => { if (input) void form.submit(input); }} />
          <Button title="Cancel" variant="secondary" onPress={close} disabled={form.submitting} />
        </>
      )}>
        {mode === 'manual' && limits && !form.optionsError ? (
          <MemoryPhotoPicker
            tripId={tripId}
            header={fields}
            selected={selected}
            onSelectionChange={setSelected}
            max={limits.max}
            disabled={form.submitting}
          />
        ) : (
          <ScrollView keyboardShouldPersistTaps="handled">{fields}</ScrollView>
        )}
      </Screen>
    </Modal>
  );
}

function MemoryPhotoPicker({ tripId, selected, onSelectionChange, max, disabled, header }: {
  tripId: string;
  selected: string[];
  onSelectionChange: React.Dispatch<React.SetStateAction<string[]>>;
  max: number;
  disabled: boolean;
  header: React.ReactElement;
}) {
  const photoScope = useTripPhotoScope(tripId);
  const gallery = useTripPhotos(tripId, photoScope);
  const { loadFirstPage, tombstonedPhotoIds } = gallery;
  const mediaOpen = useSyncExternalStore(subscribeToPrivateMediaGeneration, isPrivateMediaSessionOpen);

  useEffect(() => {
    if (mediaOpen) void loadFirstPage('initial');
  }, [loadFirstPage, mediaOpen]);

  useEffect(() => {
    if (tombstonedPhotoIds.size) {
      onSelectionChange((current) => current.filter((id) => !tombstonedPhotoIds.has(id)));
    }
  }, [onSelectionChange, tombstonedPhotoIds]);

  return (
    <PhotoGrid
      tripId={tripId}
      photos={gallery.photos}
      selectionMode
      isSelected={(id) => selected.includes(id)}
      onPhotoPress={(id) => {
        if (disabled) return;
        onSelectionChange((current) => current.includes(id)
          ? current.filter((candidate) => candidate !== id)
          : current.length < max ? [...current, id] : current);
      }}
      onAssetNotFound={gallery.handleAssetNotFound}
      refreshing={gallery.refreshing}
      loadingMore={gallery.loadingMore}
      hasNextPage={gallery.hasNextPage}
      pageError={gallery.errorSource === 'loadMore' ? gallery.error : null}
      onRefresh={() => void loadFirstPage('refresh')}
      onEndReached={() => void gallery.loadMore()}
      onRetryPage={() => void gallery.retryLoadMore()}
      ListHeaderComponent={header}
      ListEmptyComponent={
        gallery.status === 'loading' ? <ActivityIndicator accessibilityLabel="Loading trip photos" color={colors.primary} />
          : gallery.error ? (
            <View style={styles.fields}>
              <Text style={styles.error}>{gallery.error.message}</Text>
              <Button title="Retry loading photos" variant="secondary" onPress={() => void loadFirstPage('initial')} />
            </View>
          ) : <Text style={styles.body}>No trip photos yet.</Text>
      }
    />
  );
}

const styles = StyleSheet.create({
  fields: { gap: spacing.md, paddingBottom: spacing.md },
  heading: { ...typography.heading, color: colors.text },
  body: { ...typography.body, color: colors.textMuted },
  error: { ...typography.body, color: colors.danger },
  segment: { flexDirection: 'row', padding: spacing.xs, gap: spacing.xs, borderRadius: radii.md, backgroundColor: colors.surface },
  option: { minHeight: 44, flex: 1, padding: spacing.sm, justifyContent: 'center', alignItems: 'center', borderRadius: radii.sm },
  selected: { backgroundColor: colors.primarySoft },
  label: { ...typography.label, color: colors.text },
  selectedLabel: { ...typography.label, color: colors.primary },
});
