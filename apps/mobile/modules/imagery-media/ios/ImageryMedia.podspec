Pod::Spec.new do |s|
  s.name           = 'ImageryMedia'
  s.version        = '0.1.0'
  s.summary        = 'The media kit: a photo library asset\'s files, exported and hashed, and uploaded in parts'
  s.description    = 'Expo module that exports a PhotoKit asset\'s original resources to files while hashing them with SHA-256, and uploads a part of a file to the Imagery server.'
  s.author         = 'porksphere'
  s.homepage       = 'https://github.com/porksphere/imagery'
  s.platforms      = { :ios => '26.0' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Photos', 'CryptoKit'

  s.source_files = '**/*.swift'
  s.swift_version = '5.9'
end
