import React, { useMemo, useState } from 'react';
import { Modal, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest } from '../../../src/services/api/apiClient';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { SearchField } from '../../../src/design-system/components/SearchField';
import { StatusBadge } from '../../../src/design-system/components/StatusBadge';
import { EmptyState } from '../../../src/design-system/components/EmptyState';
import { spacing } from '../../../src/design-system/tokens/spacing';
import { radii } from '../../../src/design-system/tokens/radii';
import { STYLES } from '../../../src/fixtures/mockData';

interface StyleMasterItem {
  id: string;
  code: string;
  name: string;
  buyerName?: string;
  imageUrl?: string | null;
}

export default function DressStyleImageScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tokens } = useThemeStore();
  const { isDemoMode, user } = useAuthStore();
  const factoryId = user?.factoryId;
  const { t } = useTranslation(['common', 'production', 'errors']);
  const [search, setSearch] = useState('');
  const [previewItem, setPreviewItem] = useState<StyleMasterItem | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const query = useQuery({
    queryKey: ['master-styles-images', user?.id, factoryId],
    enabled: !isDemoMode && !!factoryId,
    queryFn: () => apiRequest<StyleMasterItem[]>(`/masters/styles?factoryId=${encodeURIComponent(factoryId!)}`),
  });

  const previewUrlQuery = useQuery({
    queryKey: ['style-image-url', previewItem?.id],
    enabled: !isDemoMode && !!previewItem?.id,
    queryFn: () => apiRequest<{ signedUrl: string | null }>(`/masters/styles/${previewItem!.id}/image-url`),
  });

  const activeImageUrl = previewItem?.imageUrl ?? previewUrlQuery.data?.signedUrl ?? null;

  const items: StyleMasterItem[] = useMemo(() => {
    const raw = isDemoMode
      ? STYLES.map((s) => ({ id: s.id, code: s.code, name: s.name, buyerName: s.category, imageUrl: null }))
      : (query.data ?? []);
    const q = search.trim().toLowerCase();
    return q ? raw.filter((s) => s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q)) : raw;
  }, [isDemoMode, query.data, search]);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader title={t('production:styleImages', { defaultValue: 'Dress Style Image View' })} showBack onBack={() => router.back()} />
      <View style={{ padding: spacing[4], paddingBottom: spacing[2] }}>
        <SearchField value={search} onChangeText={setSearch} placeholder={t('common:search', { defaultValue: 'Search style code or name' })} />
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing[4], paddingBottom: insets.bottom + spacing[6] }}>
        {!isDemoMode && query.isError ? (
          <AppCard padding={spacing[4]}>
            <AppText variant="bodySmall" color="danger" bold>
              {(query.error as Error)?.message || t('errors:serverError')}
            </AppText>
            <AppButton
              title={t('common:retry')}
              size="sm"
              variant="outline"
              style={{ marginTop: spacing[2] }}
              onPress={() => void query.refetch()}
            />
          </AppCard>
        ) : !items.length ? (
          <EmptyState title={t('common:noData')} />
        ) : (
          items.map((item) => (
            <TouchableOpacity key={item.id} activeOpacity={0.85} onPress={() => setPreviewItem(item)} style={{ marginBottom: spacing[3] }}>
              <AppCard padding={spacing[3.5]}>
                <View style={styles.row}>
                  <View style={[styles.thumb, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border }]}>
                    {item.imageUrl ? (
                      <Image source={{ uri: item.imageUrl }} style={styles.thumbImg} contentFit="cover" />
                    ) : (
                      <AppText variant="caption" color="secondary">NO IMG</AppText>
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <AppText variant="label" bold mono>{item.code}</AppText>
                    <AppText variant="bodySmall">{item.name}</AppText>
                    {!!item.buyerName && <AppText variant="caption" color="secondary">{item.buyerName}</AppText>}
                  </View>
                  <StatusBadge label={item.imageUrl ? 'IMAGE' : 'PENDING SCHEMA'} variant={item.imageUrl ? 'success' : 'warning'} size="sm" />
                </View>
              </AppCard>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>

      <Modal visible={!!previewItem} transparent animationType="fade" onRequestClose={() => setPreviewItem(null)}>
        <View style={[styles.modalOverlay, { backgroundColor: tokens.overlay }]}>
          <AppCard padding={spacing[4]} style={styles.modalCard}>
            <AppText variant="h4" bold>{previewItem?.name}</AppText>
            <AppText variant="caption" color="secondary" mono>{previewItem?.code}</AppText>
            <View style={[styles.previewBox, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border }]}>
              {activeImageUrl ? (
                <Image
                  source={{ uri: activeImageUrl }}
                  style={[styles.fullImg, zoomed && { transform: [{ scale: 1.8 }] }]}
                  contentFit="contain"
                />
              ) : (
                <EmptyState
                  title={t('common:noData', { defaultValue: 'No style reference image' })}
                  message="No image uploaded yet in private storage."
                />
              )}
            </View>
            <View style={styles.modalActions}>
              {!!activeImageUrl && (
                <AppButton title={zoomed ? 'Reset Zoom' : 'Zoom 1.8x'} variant="outline" size="sm" onPress={() => setZoomed((z) => !z)} />
              )}
              <AppButton title={t('common:close', { defaultValue: 'Close' })} size="sm" onPress={() => { setZoomed(false); setPreviewItem(null); }} />
            </View>
          </AppCard>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  thumb: { width: 52, height: 52, borderRadius: radii.md, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  thumbImg: { width: '100%', height: '100%' },
  modalOverlay: { flex: 1, justifyContent: 'center', padding: spacing[4] },
  modalCard: { maxHeight: '85%' },
  previewBox: { height: 280, borderRadius: radii.md, borderWidth: 1, marginVertical: spacing[3], overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
  fullImg: { width: '100%', height: '100%' },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] },
});
