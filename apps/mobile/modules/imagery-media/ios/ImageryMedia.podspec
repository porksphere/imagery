Pod::Spec.new do |s|
  s.name           = 'ImageryMedia'
  s.version        = '0.1.0'
  s.summary        = 'The media kit: the photo grid, the editor\'s canvas, and backup that goes on in the background'
  s.description    = 'Expo module that exports a PhotoKit asset\'s original resources to files while hashing them with SHA-256, and uploads a part of a file to the Imagery server.'
  s.author         = 'porksphere'
  s.homepage       = 'https://github.com/porksphere/imagery'
  s.platforms      = { :ios => '26.0' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Photos', 'PhotosUI', 'CryptoKit', 'BackgroundTasks', 'Security', 'MapKit', 'CoreLocation', 'ImageIO', 'CoreGraphics'

  s.source_files = '**/*.swift'
  s.swift_version = '5.9'
  # The editor draws every pixel in Swift (EditMath): unoptimised, as a debug build would leave it,
  # a picture takes seconds.
  s.pod_target_xcconfig = { 'SWIFT_OPTIMIZATION_LEVEL' => '-O' }
end
