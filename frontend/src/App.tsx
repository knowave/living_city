import { loadConfig } from './api/config'
import { CityScene } from './render/CityScene'
import { RestWorld } from './ui/RestWorld'
import { WorldGuidance } from './ui/WorldGuidance'

const config = loadConfig() // location is fixed for the page: world changes navigate (?world=)

export default function App() {
  return (
    <div className="h-screen w-screen">
      {config.source === 'mock' ? (
        <CityScene />
      ) : config.worldId === null ? (
        <WorldGuidance reason={config.worldError} raw={config.raw} />
      ) : (
        <RestWorld key={config.worldId} config={config} />
      )}
    </div>
  )
}
