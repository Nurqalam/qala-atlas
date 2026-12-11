import CityApp from '@/components/CityApp';
import { chatGPTSignOutPath } from './chatgpt-auth';
export default function Home() { return <CityApp signOutPath={chatGPTSignOutPath('/')} />; }
