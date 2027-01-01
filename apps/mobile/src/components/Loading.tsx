import { RefreshControl, type RefreshControlProps, type TextProps } from 'react-native';
import { useT } from '../i18n';
import { Text } from './Text';
import { useTheme } from './theme';

export function LoadingLabel({ style }: Pick<TextProps, 'style'>) {
  const { t } = useT();
  return (
    <Text variant="subhead" tone="secondary" accessibilityState={{ busy: true }} style={[{ textAlign: 'center' }, style]}>
      {t('common.loading')}
    </Text>
  );
}

export function PullToRefresh(props: RefreshControlProps) {
  const { t } = useT();
  const theme = useTheme();
  return (
    <RefreshControl
      {...props}
      tintColor="transparent"
      colors={['transparent']}
      progressBackgroundColor="transparent"
      title={props.refreshing ? t('common.loading') : undefined}
      titleColor={theme.textSecondary}
      accessibilityState={{ busy: props.refreshing }}
    />
  );
}
