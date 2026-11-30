Pod::Spec.new do |s|
  s.name           = 'NavBarTitle'
  s.version        = '0.1.0'
  s.summary        = 'Titles a screen the way Photos titles its grids'
  s.description    = 'Expo native view that puts the owning screen\'s large title on the bar\'s own row, sets its subtitle, and darkens the bar while the screen shows photos under it.'
  s.author         = 'porksphere'
  s.homepage       = 'https://github.com/porksphere/imagery'
  s.platforms      = { :ios => '26.0' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.swift_version = '5.9'
end
