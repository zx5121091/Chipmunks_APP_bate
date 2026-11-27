import { useNavigationState } from 'expo-router/react-navigation';
import SettingsScreen from '@/screens/settings';

export default function SettingsTab() {
  const tabSelected = useNavigationState(state => state.routes[state.index]?.name === 'settings');
  return <SettingsScreen tabSelected={tabSelected} />;
}
