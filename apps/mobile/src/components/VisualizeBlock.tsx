import { randomUUID } from 'expo-crypto';
import { useMemo, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { useT } from '../i18n';
import { type as scale, useTheme } from './theme';
import {
  VISUALIZE_MAX_HEIGHT,
  VISUALIZE_PLACEHOLDER_HEIGHT,
  parseVisualizeHeightMessage,
  prepareVisualizeBlock,
  visualizePalette,
} from './visualizeMarkdown';

export function VisualizeBlock({ source, fallback }: { source: string; fallback: ReactNode }) {
  const theme = useTheme();
  const { t } = useT();
  const [nonce] = useState(() => randomUUID());
  const palette = useMemo(() => visualizePalette(theme, scale.reading.fontSize), [theme]);
  const html = useMemo(
    () => prepareVisualizeBlock(source, palette, nonce),
    [source, palette, nonce],
  );
  const [height, setHeight] = useState(VISUALIZE_PLACEHOLDER_HEIGHT);
  const [shownHtml, setShownHtml] = useState(html);
  if (shownHtml !== html) {
    setShownHtml(html);
    setHeight(VISUALIZE_PLACEHOLDER_HEIGHT);
  }
  if (html === null || Platform.OS === 'web') return <>{fallback}</>;

  const onMessage = (event: WebViewMessageEvent) => {
    const next = parseVisualizeHeightMessage(event.nativeEvent.data);
    if (next !== null) setHeight(next);
  };

  return (
    <View style={[styles.frame, { height }]}>
      <WebView
        source={{ html }}
        originWhitelist={['about:blank']}
        javaScriptEnabled
        domStorageEnabled={false}
        cacheEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        setSupportMultipleWindows={false}
        setBuiltInZoomControls={false}
        setDisplayZoomControls={false}
        scrollEnabled={height >= VISUALIZE_MAX_HEIGHT}
        bounces={false}
        overScrollMode="never"
        onShouldStartLoadWithRequest={(request) => request.url === 'about:blank'}
        onMessage={onMessage}
        accessibilityLabel={t('chat.visualize.title')}
        style={styles.webview}
        containerStyle={styles.webview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', overflow: 'hidden', backgroundColor: 'transparent' },
  webview: { flex: 1, backgroundColor: 'transparent' },
});
