import ReactDOM from 'react-dom/client'
import App from './App.js'

console.log('Trzsz web client starting...')

const container = document.getElementById('root')
if (container == null) throw new Error('Missing root element')
const root = ReactDOM.createRoot(container)
root.render(<App />)
